import { Prisma } from "@prisma/client";

import { GET } from "@/app/r/[slug]/route";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import { getPrisma, disconnectPrisma } from "@/lib/db/prisma";
import { REDIS_KEY_PREFIX_SETTING } from "@/lib/config/constants";
import { invalidateSettingCache } from "@/lib/settings/read";
import {
  cleanupProbeCampaign,
  ensureProbeCampaign,
  restoreRedisKeys,
  snapshotRedisKeys,
  visitorKeyFromSetCookie,
} from "./_probe_support";

try {
  process.loadEnvFile();
} catch {
}

const SLUG = "probe-c3";

let passed = 0;
let failed = 0;

function record(ok: boolean, label: string, measured: string): void {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${label}  [${measured}]`);
  } else {
    failed += 1;
    console.log(`FAIL  ${label}  [${measured}]`);
  }
}

function browserHeaders(ip: string): Headers {
  return new Headers({
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": ip,
  });
}

function callRoute(ip: string, slug: string): Promise<Response> {
  return GET(new Request(`http://localhost:3000/r/${slug}`, { headers: browserHeaders(ip) }), {
    params: Promise.resolve({ slug }),
  });
}

async function waitReady(redis: ReturnType<typeof getRedis>): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    if (redis.status === "ready") return resolve();
    redis.once("ready", () => resolve());
  });
}

async function countSettingsKeys(redis: ReturnType<typeof getRedis>): Promise<string[]> {
  await waitReady(redis);
  return redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`);
}

async function runParts(visitorKeys: string[]): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();

  const BATCH_KEYS = [
    "safe_mode_enabled",
    "safe_mode_html",
    "safe_mode_until",
    "ip_rate_limit_min",
    "ip_rate_limit_day",
    "interstitial_delay_ms",
    "interstitial_copy",
    "global_fallback_url",
    "visitor_dedup_size",
    "link_token_ttl_s",
    "platform_split_enabled",
    "geo_routing_mode",
    "hidden_tab_timeout_s",
  ];

  const originalSafeModeRow = await prisma.systemSetting.findUnique({
    where: { key: "safe_mode_enabled" },
  });
  const originalSafeMode = (originalSafeModeRow?.valueJson ?? false) === true;

  const ipA = "203.0.113.231";
  try {
    const keys = await countSettingsKeys(redis);
    if (keys.length > 0) await redis.del(...keys);

    await prisma.systemSetting.update({
      where: { key: "safe_mode_enabled" },
      data: { valueJson: true },
    });

    const res = await callRoute(ipA, SLUG);
    const setCookie = res.headers.get("set-cookie");
    const warmed = await countSettingsKeys(redis);

    const batchPresent = BATCH_KEYS.every((k) =>
      warmed.includes(`${REDIS_KEY_PREFIX_SETTING}${k}`),
    );
    const batchOnly = warmed.length === BATCH_KEYS.length + 1 && batchPresent;

    record(
      res.status === 503 && setCookie !== null,
      "(A1) safe-mode route: 503 + Set-Cookie",
      `status=${res.status} setCookie=${setCookie !== null}`,
    );
    record(
      batchPresent,
      `(A2) all ${BATCH_KEYS.length} batch keys warmed by the single batch call`,
      `batchKeysPresent=${batchPresent} warmedKeys=${JSON.stringify(warmed.sort())}`,
    );
    record(
      batchOnly,
      `(A3) scan = exactly ${BATCH_KEYS.length} batch keys (+1 custom_ua_blocklist warmed by gate)`,
      `total=${warmed.length} batch=${BATCH_KEYS.length}`,
    );
  } finally {
    await prisma.systemSetting.update({
      where: { key: "safe_mode_enabled" },
      data: { valueJson: originalSafeMode },
    });
    await invalidateSettingCache("safe_mode_enabled");
    const keys = await countSettingsKeys(redis);
    if (keys.length > 0) await redis.del(...keys);
  }

  const originalDelayRow = await prisma.systemSetting.findUnique({
    where: { key: "interstitial_delay_ms" },
  });
  const originalDelay = originalDelayRow === null ? null : originalDelayRow.valueJson;

  const partBSafeModeRow = await prisma.systemSetting.findUnique({
    where: { key: "safe_mode_enabled" },
  });
  const partBSafeMode = (partBSafeModeRow?.valueJson ?? false) === true;

  const ipB = "203.0.113.232";
  try {
    const keys = await countSettingsKeys(redis);
    if (keys.length > 0) await redis.del(...keys);

    await prisma.systemSetting.update({
      where: { key: "interstitial_delay_ms" },
      data: { valueJson: 0 },
    });
    await invalidateSettingCache("interstitial_delay_ms");

    await prisma.systemSetting.update({
      where: { key: "safe_mode_enabled" },
      data: { valueJson: false },
    });
    await invalidateSettingCache("safe_mode_enabled");

    const res = await callRoute(ipB, SLUG);
    const body = await res.text();
    const hasGo = body.includes("go();");
    const noSetTimeoutGo = !body.includes("setTimeout(go");

    const partBKey = visitorKeyFromSetCookie(res.headers.get("set-cookie"));
    if (partBKey !== null) visitorKeys.push(partBKey);

    record(
      res.status === 200 && hasGo && noSetTimeoutGo,
      "(B1) delay=0 -> 200, body contains go(); but not setTimeout(go)",
      `status=${res.status} hasGo=${hasGo} noSetTimeoutGo=${noSetTimeoutGo}`,
    );
  } finally {
    await prisma.systemSetting.update({
      where: { key: "safe_mode_enabled" },
      data: { valueJson: partBSafeMode },
    });
    await invalidateSettingCache("safe_mode_enabled");

    await prisma.systemSetting.update({
      where: { key: "interstitial_delay_ms" },
      data: { valueJson: originalDelay === null ? Prisma.JsonNull : originalDelay },
    });
    await invalidateSettingCache("interstitial_delay_ms");
    const keys = await countSettingsKeys(redis);
    if (keys.length > 0) await redis.del(...keys);
  }

  console.log("");
  console.log(`TOTAL=${passed + failed} FAILURES=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const redisBefore = await snapshotRedisKeys();
  const campaign = await ensureProbeCampaign(SLUG);
  const visitorKeys: string[] = [];
  try {
    await runParts(visitorKeys);
  } catch (error: unknown) {
    failed += 1;
    console.log(`FAIL  probe threw: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    const redisDiff = await restoreRedisKeys(redisBefore);
    console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
    await cleanupProbeCampaign(campaign.campaignId, visitorKeys);
    await disconnectRedis();
    await disconnectPrisma();
  }
}

main();
