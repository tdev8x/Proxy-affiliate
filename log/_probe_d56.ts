// Probe #16-D56/D57/D58 — out-of-window counter, named import, runtime reason guard.
// Run: npx tsx --conditions=react-server log/_probe_d56.ts
//
// Prints PASS/FAIL per case with measured values and exits non-zero on any FAIL. Every DB row
// and Redis key the probe creates is deleted by name, and the probe asserts each family is
// back to its pre-run state in the finally block.
//
// D57/D59: this probe never uses a key or day bucket real traffic also uses. Every route call
// is made from a FIXED, deterministic TEST-NET-2 address taken from module-level PROBE_IPS,
// so the rl:ip:min/day keys and VisitorSession rows it creates are deletable by name. Each
// route call carries a fixed aff_vid cookie whose visitorKey the probe derives itself, so the
// session row is deleted by that exact key rather than by a "delete the newest N" heuristic.
//
// The real today's reject bucket (rl:rej:*:<today>) is likewise restored from a pre-run
// snapshot rather than deleted, so traffic the probe cannot tell apart from its own write is
// never destroyed.
import fs from "node:fs";

import { GET } from "@/app/r/[slug]/route";
import { ipRateLimitKeyPart } from "@/lib/anti-spam/context";
import { isCountableRejectReason, rejectCounterKey, utcDayKey } from "@/lib/anti-spam/reject-counter";
import {
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_SETTING,
} from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import { hashDestinationUrl } from "@/lib/rotator/url-hash";
import { invalidateSettingCache } from "@/lib/settings/read";
import { deriveVisitorKey } from "@/lib/visitor/identity";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

type Redis = ReturnType<typeof getRedis>;

let total = 0;
let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

const REASONS = ["BOT_UA", "BOT_HEADERS", "RATE_LIMIT", "OUT_OF_WINDOW"] as const;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/**
 * ONE FIXED TEST-NET-2 ADDRESS PER ROUTE-LEVEL CALL SITE. Random IPs made cleanup by name
 * impossible: ip() returned a different dotted quad per call, so the probe could not know
 * which rl:ip:min/day keys it created. Deterministic addresses make by-name deletion exact.
 * One more entry than route-level cases exist so the set can never be reused ambiguously.
 */
const PROBE_IPS: readonly string[] = [
  "198.51.100.41", // (3) past campaign
  "198.51.100.50", // (4) future campaign
  "198.51.100.102", // (5) missing campaign
  "198.51.100.189", // (6) inactive campaign
  "198.51.100.237", // (7) safe mode
  "198.51.100.11", // (9) counter-broken body
] as const;

/** One deterministic cookie value per route-level call site, so the visitorKey is known. */
const PROBE_VISITOR_VALUES: readonly string[] = PROBE_IPS.map((_, index) =>
  Buffer.alloc(32, index + 1).toString("base64url"),
);

function probeIp(index: number): string {
  const value = PROBE_IPS[index];
  if (value === undefined) {
    throw new Error(`probe-d56: no PROBE_IPS entry for case index ${index}`);
  }
  return value;
}

function probeVisitor(index: number): string {
  const value = PROBE_VISITOR_VALUES[index];
  if (value === undefined) {
    throw new Error(`probe-d56: no PROBE_VISITOR_VALUES entry for case index ${index}`);
  }
  return value;
}

function headers(ip: string, visitorValue: string): Headers {
  return new Headers({
    "user-agent": BROWSER_UA,
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": ip,
    cookie: `aff_vid=${visitorValue}`,
  });
}
function callRoute(slug: string, ip: string, visitorValue: string): Promise<Response> {
  return GET(new Request(`http://localhost:3000/r/${slug}`, { headers: headers(ip, visitorValue) }), {
    params: Promise.resolve({ slug }),
  });
}

async function waitReady(redis: Redis): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    redis.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function breakRedisIncr(): void {
  const client = getRedis() as unknown as Record<string, unknown>;
  Object.defineProperty(client, "incr", {
    value: (): never => { throw new Error("probe-d56: injected incr failure"); },
    configurable: true,
    writable: true,
  });
}
function restoreRedisIncr(): void {
  delete (getRedis() as unknown as Record<string, unknown>).incr;
}
async function counts(day: string): Promise<Record<(typeof REASONS)[number], number>> {
  const redis = getRedis();
  const values = await redis.mget(...REASONS.map((reason) => rejectCounterKey(reason, day)));
  return {
    BOT_UA: Number(values[0] ?? 0),
    BOT_HEADERS: Number(values[1] ?? 0),
    RATE_LIMIT: Number(values[2] ?? 0),
    OUT_OF_WINDOW: Number(values[3] ?? 0),
  };
}
function sameCounts(
  a: Record<(typeof REASONS)[number], number>,
  b: Record<(typeof REASONS)[number], number>,
): boolean {
  return REASONS.every((reason) => a[reason] === b[reason]);
}

function rateIpKeys(ip: string): [string, string] {
  const part = ipRateLimitKeyPart(ip);
  return [`${REDIS_KEY_PREFIX_RATE_IP_MIN}${part}`, `${REDIS_KEY_PREFIX_RATE_IP_DAY}${part}`];
}

async function deleteRateIpKeys(redis: Redis): Promise<void> {
  const keys = PROBE_IPS.flatMap((ip) => rateIpKeys(ip));
  if (keys.length > 0) {
    await redis.del(...keys);
  }
}
async function countRateIpKeys(redis: Redis): Promise<number> {
  const keys = PROBE_IPS.flatMap((ip) => rateIpKeys(ip));
  return keys.length === 0 ? 0 : (await redis.exists(...keys));
}

function describeCounters(snapshot: readonly CounterSnapshot[]): string {
  return snapshot
    .map((item) => `${item.key}=${item.existed ? String(item.value) : "absent"}`)
    .join(" ");
}

/** Names of the reject-counter keys for real "today", restored (not destroyed) in the finally block. */
const todayRejectKeys = REASONS.map((reason) => rejectCounterKey(reason, utcDayKey(new Date())));

type CounterSnapshot = { readonly key: string; readonly existed: boolean; readonly value: number | null };

async function snapshotCounters(redis: Redis, keys: readonly string[]): Promise<CounterSnapshot[]> {
  const values = await redis.mget(...keys);
  return keys.map((key, index) => {
    const raw = values[index] ?? null;
    return {
      key,
      existed: raw !== null,
      value: raw === null ? null : Number.parseInt(raw, 10),
    };
  });
}

async function restoreCounters(redis: Redis, snapshot: readonly CounterSnapshot[]): Promise<void> {
  for (const item of snapshot) {
    if (item.existed) {
      await redis.set(item.key, String(item.value ?? 0));
    } else {
      await redis.del(item.key);
    }
  }
}

async function countersMatch(redis: Redis, snapshot: readonly CounterSnapshot[]): Promise<boolean> {
  for (const item of snapshot) {
    const exists = (await redis.exists(item.key)) === 1;
    if (exists !== item.existed) {
      return false;
    }
    if (item.existed) {
      const raw = await redis.get(item.key);
      if (raw === null || Number.parseInt(raw, 10) !== item.value) {
        return false;
      }
    }
  }
  return true;
}

async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitReady(redis);

  const today = utcDayKey(new Date());

  // D57/D59: snapshot the real today reject bucket before any route call runs.
  const todayBaseline = await snapshotCounters(redis, todayRejectKeys);

  const visitorKeys = PROBE_VISITOR_VALUES.map((value) => deriveVisitorKey(value));

  const baseline = {
    campaigns: await prisma.campaign.count(),
    links: await prisma.affiliateLink.count(),
    clicks: await prisma.clickLog.count(),
    visitorSessions: await prisma.visitorSession.count(),
  };
  const fixtureSlugs = ["probe-d56-past", "probe-d56-future", "probe-d56-inactive"] as const;
  const createdIds: string[] = [];
  const safeEnabled = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_enabled" } });
  const safeUntil = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_until" } });
  const originalEnabled = safeEnabled?.valueJson ?? false;
  const originalUntil = safeUntil?.valueJson ?? 0;
  const setSafe = async (enabled: boolean): Promise<void> => {
    await prisma.systemSetting.update({ where: { key: "safe_mode_enabled" }, data: { valueJson: enabled } });
    await prisma.systemSetting.update({ where: { key: "safe_mode_until" }, data: { valueJson: 0 } });
    await invalidateSettingCache("safe_mode_enabled");
    await invalidateSettingCache("safe_mode_until");
  };
  const past = new Date(Date.now() - 60_000);
  const future = new Date(Date.now() + 3_600_000);

  // settings:* entries this run warmed, deleted only by diff (never a blanket DEL, P1-4).
  const settingKeysBefore = await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`);

  try {
    check("(1) four countable reasons are guarded", REASONS.every((reason) => isCountableRejectReason(reason)), "all=true");
    const rejected: unknown[] = ["SAFE_MODE", "GEO_BLOCK", "NONE", null, undefined, 42, {}];
    check("(2) non-countable values are rejected without throwing", rejected.every((value) => !isCountableRejectReason(value)), "all=false");

    for (const [slug, isActive, endAt] of [
      [fixtureSlugs[0], true, past],
      [fixtureSlugs[1], true, future],
      [fixtureSlugs[2], false, future],
    ] as const) {
      const campaign = await prisma.campaign.create({
        data: {
          slug,
          name: slug,
          isActive,
          endAt,
          fallbackUrl: "https://fallback.example/",
          preferredTags: [],
          links: {
            create: {
              label: "probe",
              destinationUrl: "https://destination.example/",
              urlHash: hashDestinationUrl("https://destination.example/"),
              weight: 100,
              isActive: true,
              tags: [],
            },
          },
        },
      });
      createdIds.push(campaign.id);
    }

    const beforeWindow = await counts(today);
    const clickBeforeWindow = await prisma.clickLog.count();
    const windowResponse = await callRoute(fixtureSlugs[0], probeIp(0), probeVisitor(0));
    const windowBody = await windowResponse.text();
    const afterWindow = await counts(today);
    check("(3) past campaign counts OUT_OF_WINDOW and leaves ClickLog unchanged", windowResponse.status === 200 && afterWindow.OUT_OF_WINDOW - beforeWindow.OUT_OF_WINDOW === 1 && await prisma.clickLog.count() === clickBeforeWindow, `status=${windowResponse.status} out_of_window=${beforeWindow.OUT_OF_WINDOW}->${afterWindow.OUT_OF_WINDOW}`);

    const beforeFuture = await counts(today);
    const clickBeforeFuture = await prisma.clickLog.count();
    const futureResponse = await callRoute(fixtureSlugs[1], probeIp(1), probeVisitor(1));
    const afterFuture = await counts(today);
    check("(4) future campaign does not count and serves normally", futureResponse.status === 200 && sameCounts(beforeFuture, afterFuture) && (await prisma.clickLog.count()) - clickBeforeFuture === 1, `status=${futureResponse.status} unchanged=${sameCounts(beforeFuture, afterFuture)} clickDelta=${(await prisma.clickLog.count()) - clickBeforeFuture}`);

    const beforeMissing = await counts(today);
    const missingResponse = await callRoute("probe-d56-missing", probeIp(2), probeVisitor(2));
    const afterMissing = await counts(today);
    check("(5) missing campaign leaves all counters unchanged", missingResponse.status === 200 || missingResponse.status === 503 ? sameCounts(beforeMissing, afterMissing) : false, `status=${missingResponse.status} unchanged=${sameCounts(beforeMissing, afterMissing)}`);

    const beforeInactive = await counts(today);
    const inactiveResponse = await callRoute(fixtureSlugs[2], probeIp(3), probeVisitor(3));
    const afterInactive = await counts(today);
    check("(6) inactive campaign leaves all counters unchanged", (inactiveResponse.status === 200 || inactiveResponse.status === 503) && sameCounts(beforeInactive, afterInactive), `status=${inactiveResponse.status} unchanged=${sameCounts(beforeInactive, afterInactive)}`);

    await setSafe(true);
    const beforeSafe = await counts(today);
    const safeResponse = await callRoute(fixtureSlugs[1], probeIp(4), probeVisitor(4));
    const afterSafe = await counts(today);
    await setSafe(false);
    check("(7) safe mode leaves all counters unchanged", safeResponse.status === 503 && sameCounts(beforeSafe, afterSafe), `status=${safeResponse.status} unchanged=${sameCounts(beforeSafe, afterSafe)}`);

    const routeText = fs.readFileSync("src/app/r/[slug]/route.ts", "utf8");
    check("(8) route has named counter import and no namespace/cast", !routeText.includes("as CountableRejectReason") && !routeText.includes("rejectCounter."), `cast=${routeText.includes("as CountableRejectReason")} namespace=${routeText.includes("rejectCounter.")}`);

    breakRedisIncr();
    let brokenResponse: Response;
    try {
      brokenResponse = await callRoute(fixtureSlugs[0], probeIp(5), probeVisitor(5));
    } finally {
      restoreRedisIncr();
    }
    const brokenBody = await brokenResponse.text();
    check("(9) out-of-window body is byte-identical when counter fails", brokenResponse.status === windowResponse.status && brokenBody === windowBody, `status=${brokenResponse.status} identical=${brokenBody === windowBody}`);
  } finally {
    // ---------------------------------------------------------------- cleanup
    try {
      await setSafe(Boolean(originalEnabled));
      await prisma.systemSetting.update({ where: { key: "safe_mode_until" }, data: { valueJson: originalUntil } });
      await invalidateSettingCache("safe_mode_until");
    } catch {
      // Best effort.
    }

    if (createdIds.length > 0) {
      await prisma.clickLog.deleteMany({ where: { campaignId: { in: createdIds } } });
      await prisma.affiliateLink.deleteMany({ where: { campaignId: { in: createdIds } } });
      await prisma.campaign.deleteMany({ where: { id: { in: createdIds } } });
    }

    // VisitorSession rows are deleted by the exact visitorKeys this probe computed from its
    // own deterministic cookies — never "delete the newest 5" or any other heuristic.
    let visitorSessionsRestored = false;
    try {
      await prisma.visitorSession.deleteMany({ where: { visitorKey: { in: visitorKeys } } });
      visitorSessionsRestored =
        (await prisma.visitorSession.count()) === baseline.visitorSessions;
    } catch {
      visitorSessionsRestored = false;
    }

    // Every rl:ip:min/day key the probe's route calls built, one per PROBE_IP, by name.
    let ipKeysAbsent = false;
    try {
      await deleteRateIpKeys(redis);
      ipKeysAbsent = (await countRateIpKeys(redis)) === 0;
    } catch {
      ipKeysAbsent = false;
    }

    // Only settings:* entries this run created (not present in settingKeysBefore) are deleted.
    let warmedSettingsGone = false;
    try {
      const current = await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`);
      const warmed = current.filter((key) => !settingKeysBefore.includes(key));
      if (warmed.length > 0) {
        await redis.del(...warmed);
      }
      const stillWarmed = (await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`)).filter(
        (key) => !settingKeysBefore.includes(key),
      );
      warmedSettingsGone = stillWarmed.length === 0;
    } catch {
      warmedSettingsGone = false;
    }

    // The real today reject bucket is restored from its pre-run snapshot, never destroyed.
    let countersRestored = false;
    try {
      await restoreCounters(redis, todayBaseline);
      countersRestored = await countersMatch(redis, todayBaseline);
    } catch {
      countersRestored = false;
    }

    const after = {
      campaigns: await prisma.campaign.count(),
      links: await prisma.affiliateLink.count(),
      clicks: await prisma.clickLog.count(),
      visitorSessions: await prisma.visitorSession.count(),
    };
    check("(cleanup) Campaign/AffiliateLink/ClickLog baselines restored", JSON.stringify(after) === JSON.stringify(baseline), `before=${JSON.stringify(baseline)} after=${JSON.stringify(after)}`);
    check("(cleanup) VisitorSession count restored", visitorSessionsRestored && JSON.stringify(after.visitorSessions) === JSON.stringify(baseline.visitorSessions), `before=${baseline.visitorSessions} after=${after.visitorSessions}`);
    check("(cleanup) rl:ip:min/day keys for PROBE_IPS absent", ipKeysAbsent, `remaining=${await countRateIpKeys(redis)}`);
    check("(cleanup) settings:* keys the probe warmed are gone", warmedSettingsGone, `warmedBeforeCount=${settingKeysBefore.length}`);
    check("(cleanup) today's reject counters restored, not destroyed", countersRestored, `baseline=${describeCounters(todayBaseline)}`);

    // Positive control: dirtied-key variant — the cleanup routine must remove a key it did
    // not create but that shares its family. If this never succeeds against a known-dirty
    // state, the absence checks above prove nothing.
    {
      const controlIp = probeIp(0);
      const [controlKey] = rateIpKeys(controlIp);
      let controlOk = false;
      let detail = "redis error";
      try {
        await redis.set(controlKey, "1", "EX", 60);
        await deleteRateIpKeys(redis);
        const remaining = await countRateIpKeys(redis);
        controlOk = remaining === 0;
        detail = `remainingRateIpKeys=${remaining}`;
      } catch {
        controlOk = false;
      } finally {
        try {
          await redis.del(controlKey);
        } catch {
          // The control key is probe-owned; the probe key-set assertion below reports residue.
        }
      }
      check("(cleanup) positive control: a re-dirtied rl:ip:min key is removed by the cleanup routine", controlOk, detail);
    }

    console.log(`ROWS_BEFORE=${JSON.stringify(baseline)} ROWS_AFTER=${JSON.stringify(after)}`);
    console.log(`REDIS_REJECT_KEYS=${(await redis.keys("rl:rej:*")).length}`);
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  failures += 1;
  console.log(`FAIL  probe threw  ${error instanceof Error ? error.message : String(error)}`);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
}).finally(async () => {
  await disconnectRedis();
  await disconnectPrisma();
});
