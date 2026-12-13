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

export function randomIp(): string {
  const block = Math.random() < 0.5 ? "203.0.113" : "198.51.100";
  return `${block}.${1 + Math.floor(Math.random() * 254)}`;
}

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
  destinationUrl?: string;
  weight?: number;
};

export type ProbeCampaign = {
  campaignId: string;
  slug: string;
  linkIds: string[];
};

function defaultLinks(): Required<Pick<ProbeLinkSpec, "label" | "destinationUrl" | "weight">>[] {
  return [
    { label: "A", destinationUrl: "https://shopee.vn/product/1000/2000", weight: 100 },
    { label: "B", destinationUrl: "https://shopee.vn/product/1001/2001", weight: 100 },
  ];
}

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
  client.on("error", () => {
  });
  return client;
}

async function waitForRedisReady(redis: Redis): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    if (redis.status === "ready") return resolve();
    redis.once("ready", () => resolve());
  });
}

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

async function scanManagedKeys(redis: Redis): Promise<string[]> {
  const keys: string[] = [];
  for (const prefix of MANAGED_REDIS_PREFIXES) {
    const batch = await scanKeys(redis, `${prefix}*`);
    for (const key of batch) keys.push(key);
  }
  return keys;
}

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

export type RedisKeySet = { dbsize: number; keys: string[] };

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

export async function withStandaloneRedis<T>(fn: (redis: Redis) => Promise<T>): Promise<T> {
  const redis = constructStandaloneRedis();
  try {
    await waitForRedisReady(redis);
    return await fn(redis);
  } finally {
    await redis.disconnect();
  }
}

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
      if (!currentKeys.has(key)) continue;
      if (state.type !== "string" || state.value === null) continue;
      const live = await redis.get(key);
      if (live === state.value) continue;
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

export function visitorKeyFromSetCookie(setCookie: string | null): string | null {
  if (setCookie === null) return null;
  const match = new RegExp(`(?:^|;\\s*)${COOKIE_VISITOR_ID}=([^;]+)`).exec(setCookie);
  const raw = match === null ? null : match[1] ?? null;
  return raw === null ? null : deriveVisitorKey(raw);
}
