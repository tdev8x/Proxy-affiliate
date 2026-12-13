// Shared probe support (scratch, gitignored). Started in D59 to give every probe its own
// dedicated campaign so probe traffic never lands on the real "demo" campaign, and to make
// cleanup deterministic (Delete ClickLog -> AffiliateLink -> Campaign -> VisitorSession, the
// only order the FKs allow: ClickLog.campaignId is ON DELETE SET NULL, so deleting the
// campaign first would orphan the click rows instead of removing them).
//
// Slug convention: every probe slug is unique and MUST NOT contain "demo" so a gate can tell
// probe residue apart from real traffic by slug alone.
import "server-only";

import {
  COOKIE_VISITOR_ID,
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_REJECT_COUNTER,
  REDIS_KEY_PREFIX_SETTING,
  REDIS_KEY_PREFIX_TOKEN,
} from "@/lib/config/constants";
import { Redis } from "ioredis";
import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";
import { hashDestinationUrl } from "@/lib/rotator/url-hash";
import { deriveVisitorKey } from "@/lib/visitor/identity";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/** A fresh random client IP so rate-limit counters never collide across runs/probes. */
export function randomIp(): string {
  const block = Math.random() < 0.5 ? "203.0.113" : "198.51.100";
  return `${block}.${1 + Math.floor(Math.random() * 254)}`;
}

/** The 200-shaped browser headers the request-context gate accepts. */
export function browserHeaders(ip: string): Headers {
  return new Headers({
    "user-agent": BROWSER_UA,
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": ip,
  });
}

export type ProbeLinkSpec = {
  label: string;
  /** Defaults to a shopee product URL (matches the /product/<n>/<n> merchant pattern). */
  destinationUrl?: string;
  weight?: number;
};

export type ProbeCampaign = {
  campaignId: string;
  slug: string;
  linkIds: string[];
};

/** Two active DEAL links by default: enough for the dedup-ring (g) case in d11a. */
function defaultLinks(): Required<Pick<ProbeLinkSpec, "label" | "destinationUrl" | "weight">>[] {
  return [
    { label: "A", destinationUrl: "https://shopee.vn/product/1000/2000", weight: 100 },
    { label: "B", destinationUrl: "https://shopee.vn/product/1001/2001", weight: 100 },
  ];
}

/**
 * Create a fresh probe campaign (and its DEAL links) under a dedicated slug. Any campaign
 * already sitting on that slug is torn down first — including its click/log/link children —
 * so a crashed prior run can never make the create fail on a Unique or FK error.
 */
export async function ensureProbeCampaign(
  slug: string,
  links?: ProbeLinkSpec[],
): Promise<ProbeCampaign> {
  const prisma = getPrisma();

  const existing = await prisma.campaign.findUnique({ where: { slug } });
  if (existing !== null) {
    await prisma.clickLog.deleteMany({ where: { campaignId: existing.id } });
    await prisma.affiliateLink.deleteMany({ where: { campaignId: existing.id } });
    await prisma.campaign.deleteMany({ where: { id: existing.id } });
  }

  const campaign = await prisma.campaign.create({
    data: {
      slug,
      name: `probe ${slug}`,
      isActive: true,
      startAt: null,
      endAt: null,
      timezone: "Asia/Ho_Chi_Minh",
      fallbackUrl: null,
      preferredTags: [],
    },
  });

  const specs = links === undefined ? defaultLinks() : links;
  const linkIds: string[] = [];
  for (let i = 0; i < specs.length; i += 1) {
    const spec = specs[i]!;
    const destinationUrl = spec.destinationUrl ?? `https://shopee.vn/product/2000/${2000 + i}`;
    const row = await prisma.affiliateLink.create({
      data: {
        campaignId: campaign.id,
        label: spec.label,
        destinationUrl,
        urlHash: hashDestinationUrl(destinationUrl),
        provider: "SHOPEE",
        weight: spec.weight ?? 100,
        isActive: true,
        role: "DEAL",
        archivedAt: null,
        tags: [],
      },
    });
    linkIds.push(row.id);
  }

  return { campaignId: campaign.id, slug, linkIds };
}

/**
 * Remove everything a probe created. Order is forced by the FK directions:
 *   1. ClickLog   (campaignId is SET NULL on campaign delete, so delete the rows explicitly)
 *   2. AffiliateLink (campaignId is RESTRICT, so links must go before the campaign)
 *   3. Campaign
 *   4. VisitorSession rows the probe minted (by known visitorKey, plus any session still
 *      referenced by a click row we are about to remove).
 * visitorKeys should collect every Set-Cookie-derived key a probe saw so sessions whose
 * ClickLog row was already deleted by the probe itself are still swept up.
 */
export async function cleanupProbeCampaign(
  campaignId: string,
  visitorKeys: string[] = [],
): Promise<void> {
  const prisma = getPrisma();

  const clicks = await prisma.clickLog.findMany({
    where: { campaignId },
    select: { visitorSessionId: true },
  });
  const linkedSessionIds = [
    ...new Set(
      clicks
        .map((c) => c.visitorSessionId)
        .filter((id): id is string => id !== null),
    ),
  ];

  await prisma.clickLog.deleteMany({ where: { campaignId } });
  await prisma.affiliateLink.deleteMany({ where: { campaignId } });
  await prisma.campaign.deleteMany({ where: { id: campaignId } });

  const or: { visitorKey?: { in: string[] }; id?: { in: string[] } }[] = [];
  if (visitorKeys.length > 0) or.push({ visitorKey: { in: visitorKeys } });
  if (linkedSessionIds.length > 0) or.push({ id: { in: linkedSessionIds } });
  if (or.length > 0) {
    await prisma.visitorSession.deleteMany({ where: { OR: or } });
  }
}

// ---------------------------------------------------------------------------------------
// Redis isolation guard (D61).
//
// Probes write short-lived rate-limit counters, settings caches, reject counters and link
// tokens into the SAME shared Redis the live app uses. A probe run therefore leaves residue
// behind, and the no-TTL reject counter (rl:rej:) in particular can be picked up by the
// rollup and permanently inflate DailyStat (Math.max cannot lower it later). This guard
// snapshots every key under the managed prefixes before the probe runs and, afterwards,
// deletes only the keys the probe ADDED — restoring the caller's key set without ever
// manufacturing new residue.
//
// MANAGED_REDIS_PREFIXES is concatenated from the constants module on purpose: a future
// prefix rename cannot silently unmanage a family the probes touch. cfgver:counter is
// deliberately EXCLUDED — it is a monotonic version counter probes bump legitimately through
// cache invalidation, and reverting or deleting it would break every client's cache.
//
// IMPORTANT: snapshotRedisKeys / restoreRedisKeys use a DEDICATED standalone Redis client
// created from REDIS_URL and closed after each call. They deliberately do NOT use the app's
// shared getRedis() singleton, so a probe that snapshots Redis never warms the shared client
// ahead of the route under test. This keeps cold-start probes authentic (coldStartSkips >
// 0) while every probe stays guarded without leaking Redis keys.
export const MANAGED_REDIS_PREFIXES: readonly string[] = [
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_SETTING,
  REDIS_KEY_PREFIX_REJECT_COUNTER,
  REDIS_KEY_PREFIX_TOKEN,
];

export type RedisKeyState = {
  readonly type: string;
  readonly value: string | null;
  readonly ttl: number;
};
export type RedisSnapshot = ReadonlyMap<string, RedisKeyState>;

const SNAPSHOT_SCAN_COUNT = 100;
const RESTORE_DEL_CHUNK = 100;

/** A throwaway Redis client that never touches the app's shared getRedis() singleton. */
function constructStandaloneRedis(): Redis {
  const env = getEnv();
  const client = new Redis(env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 1500,
    commandTimeout: 1000,
    retryStrategy: () => 2000,
  });
  // Swallow connection/outage errors so a short-lived probe client cannot throw on the
  // request path or crash the process on an unhandled 'error' event.
  client.on("error", () => {
    // Swallowed by design: the guard degrades to a no-op instead of masking a probe result.
  });
  return client;
}

/** Resolve once a Redis client reaches "ready"; a snapshot before connect is empty. */
async function waitForRedisReady(redis: Redis): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    if (redis.status === "ready") return resolve();
    redis.once("ready", () => resolve());
  });
}

/** SCAN one MATCH pattern to completion and return every matching key. */
async function scanKeys(redis: Redis, pattern: string): Promise<string[]> {
  const found: string[] = [];
  let cursor = "0";
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", pattern, "COUNT", SNAPSHOT_SCAN_COUNT);
    cursor = next;
    for (const key of batch) found.push(key);
  } while (cursor !== "0");
  return found;
}

/** Every current key under a managed prefix. */
async function scanManagedKeys(redis: Redis): Promise<string[]> {
  const keys: string[] = [];
  for (const prefix of MANAGED_REDIS_PREFIXES) {
    const batch = await scanKeys(redis, `${prefix}*`);
    for (const key of batch) keys.push(key);
  }
  return keys;
}

/**
 * Record the type, string value and TTL of every key under the managed prefixes. Must wait
 * for "ready" first — an early snapshot sees zero keys and makes the later restore a no-op.
 * Keys outside the managed prefixes never appear in the returned map.
 */
export async function snapshotRedisKeys(): Promise<RedisSnapshot> {
  const redis = constructStandaloneRedis();
  try {
    await waitForRedisReady(redis);

    const snapshot = new Map<string, RedisKeyState>();
    for (const key of await scanManagedKeys(redis)) {
      const type = await redis.type(key);
      const value = type === "string" ? await redis.get(key) : null;
      const ttl = await redis.ttl(key);
      snapshot.set(key, { type, value, ttl });
    }
    return snapshot;
  } finally {
    await redis.disconnect();
  }
}

/** Full keyspace size plus the sorted list of every key (no prefix filter). */
export type RedisKeySet = { dbsize: number; keys: string[] };

/**
 * The WHOLE keyspace, via a dedicated standalone client — not just the managed prefixes.
 * The D59 gate uses this for its pristine precondition and its final assertion, which must
 * see keys like cfgver:counter that snapshotRedisKeys() deliberately excludes.
 */
export async function listAllRedisKeys(): Promise<RedisKeySet> {
  const redis = constructStandaloneRedis();
  try {
    await waitForRedisReady(redis);
    const dbsize = await redis.dbsize();
    const keys = await scanKeys(redis, "*");
    keys.sort();
    return { dbsize, keys };
  } finally {
    await redis.disconnect();
  }
}

/**
 * Run `fn` against a dedicated standalone Redis client, then disconnect. This is the escape
 * hatch the D59 gate needs to seed/read/delete its own fixture keys with raw commands
 * (SET/EXPIRE/INCR/TTL/GET/DEL) WITHOUT ever warming the app's shared getRedis() singleton.
 */
export async function withStandaloneRedis<T>(fn: (redis: Redis) => Promise<T>): Promise<T> {
  const redis = constructStandaloneRedis();
  try {
    await waitForRedisReady(redis);
    return await fn(redis);
  } finally {
    await redis.disconnect();
  }
}

/**
 * Bring Redis back to the caller's key set after a probe run, then report what happened.
 *
 * The rule is asymmetric on purpose, by prefix:
 *
 *  - DELETE-ONLY for every managed prefix except rl:rej:. A key that was present in the
 *    snapshot but is now absent may have vanished for a legitimate reason (a settings:* key
 *    carries a ~10s TTL and expires on its own mid-probe). Re-creating it from the snapshot
 *    would insert it back with the TTL recorded at snapshot time; if that TTL was already
 *    nearly spent, the ghost expires instantly, and if the snapshot recorded ttl = -1 it
 *    becomes a permanent no-TTL leftover. Either way the guard would manufacture the very
 *    residue it exists to prevent — so a missing snapshot key is simply left missing.
 *
 *  - VALUE-RESTORE for rl:rej: keys. rl:rej: is the only managed family whose COUNT is durable
 *    analytics input: the D44 rollup reads these counters and merges them into DailyStat with
 *    Math.max, so an inflated value is permanent and can never be lowered afterwards. A probe
 *    that fires a gate rule on a UTC day holding real reject traffic bumps the operator's live
 *    counter (countReject does a bare INCR), so the value has to be put back. The other
 *    prefixes must NOT be value-restored even when mutated: settings:* keys carry a ~10s TTL
 *    and are rebuilt by the app, rl:ip:* keys are per-probe clients, tok:* keys are single-use
 *    and consumed by design — overwriting any of those could revert a legitimate live change.
 *
 * Restore writes use SET <key> <value> KEEPTTL XX, never a plain SET:
 *   - XX makes the write atomic with respect to existence. If the key disappears between the
 *     scan and the write, XX turns the command into a null no-op instead of re-creating it, so
 *     the guard cannot manufacture residue.
 *   - KEEPTTL leaves the key's expiry untouched. The reject counter has no TTL today
 *     (ttl = -1); KEEPTTL keeps it that way instead of substituting the snapshot's EX/PX.
 * A null return from SET is "skipped, key was already gone", not an error, and is not counted.
 *
 * Returns { deleted, kept, restored }: `deleted` counts keys actually removed (probe-added);
 * `kept` counts snapshot keys still present (whether left untouched or restored); `restored`
 * counts rl:rej: keys whose value was actually rewritten. Never throws: on any Redis failure
 * it logs one REDIS_RESTORE line and returns zeros so it cannot mask the probe's own result.
 */
export async function restoreRedisKeys(
  before: RedisSnapshot,
): Promise<{ deleted: number; kept: number; restored: number }> {
  const redis = constructStandaloneRedis();
  try {
    await waitForRedisReady(redis);

    const current = await scanManagedKeys(redis);
    const currentKeys = new Set(current);

    const toDelete = current.filter((key) => !before.has(key));
    const kept = current.filter((key) => before.has(key)).length;

    let deleted = 0;
    for (let i = 0; i < toDelete.length; i += RESTORE_DEL_CHUNK) {
      const chunk = toDelete.slice(i, i + RESTORE_DEL_CHUNK);
      deleted += await redis.del(...chunk);
    }

    let restored = 0;
    for (const [key, state] of before) {
      if (!key.startsWith(REDIS_KEY_PREFIX_REJECT_COUNTER)) continue;
      // Never re-create a snapshot key that has since vanished (Part 1 rule, still stands).
      if (!currentKeys.has(key)) continue;
      if (state.type !== "string" || state.value === null) continue;
      const live = await redis.get(key);
      if (live === state.value) continue;
      // XX: no-op (null) if the key disappeared since the scan; count only a real write.
      const written = await redis.set(key, state.value, "KEEPTTL", "XX");
      if (written === "OK") restored += 1;
    }

    return { deleted, kept, restored };
  } catch (error: unknown) {
    console.log(
      `REDIS_RESTORE failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return { deleted: 0, kept: 0, restored: 0 };
  } finally {
    await redis.disconnect();
  }
}

/**
 * Derive the visitorKey a route response's Set-Cookie implies, so a probe can clean up the
 * VisitorSession it just caused even though the minted cookie value is opaque to it.
 */
export function visitorKeyFromSetCookie(setCookie: string | null): string | null {
  if (setCookie === null) return null;
  const match = new RegExp(`(?:^|;\\s*)${COOKIE_VISITOR_ID}=([^;]+)`).exec(setCookie);
  const raw = match === null ? null : match[1] ?? null;
  return raw === null ? null : deriveVisitorKey(raw);
}
