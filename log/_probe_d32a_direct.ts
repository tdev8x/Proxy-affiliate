// D3.2a — kill-switch proof, DIRECT phase (INTERSTITIAL_RENDER_MODE unset).
//
// The env layer memoises on the first getEnv() call, so "unset" and "token" cannot be
// exercised in one process honestly. This file runs the unset phase; its sibling
// _probe_d32a_token.ts runs the token phase in a fresh process.
//
// Run: npx tsx --conditions=react-server log/_probe_d32a_direct.ts
try {
  process.loadEnvFile();
} catch {
  /* env already present */
}
// The kill switch must be genuinely absent, not merely "not token".
delete process.env.INTERSTITIAL_RENDER_MODE;

import { disconnectPrisma } from "@/lib/db/prisma";
import { cleanupProbeCampaign, ensureProbeCampaign, restoreRedisKeys, snapshotRedisKeys, visitorKeyFromSetCookie } from "./_probe_support";

// Dedicated probe campaign, never "demo": the direct-mode serve writes one ClickLog + one
// VisitorSession against this campaign, so its residue is separable and removable by slug.
const SLUG = "probe-d32a-direct";

let total = 0;
let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

const MERCHANT_PATTERN = /https:\/\/shopee\.vn\/product\/\d+\/\d+/;

function browserRequest(ip: string): Request {
  return new Request("http://localhost/r/demo", {
    headers: {
      "user-agent":
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
      "sec-fetch-mode": "navigate",
      "x-forwarded-for": ip,
    },
  });
}

async function main(): Promise<void> {
  const { GET } = await import("@/app/r/[slug]/route");
  const { getEnv } = await import("@/lib/config/env");
  const { getRedis, disconnectRedis } = await import("@/lib/db/redis");

  const redis = getRedis();
  if (redis.status !== "ready") {
    await new Promise<void>((resolve) => {
      if (redis.status === "ready") return resolve();
      redis.once("ready", () => resolve());
    });
  }

  // Snapshot after the ready-wait and before any route call / Redis write.
  const redisBefore = await snapshotRedisKeys();

  // 1 — the unset switch resolves to the frozen default.
  const mode = getEnv().INTERSTITIAL_RENDER_MODE;
  check("1 unset INTERSTITIAL_RENDER_MODE resolves to \"direct\"", mode === "direct", `mode=${mode}`);

  const campaign = await ensureProbeCampaign(SLUG);
  try {
    // 2 — the route serves today's byte-frozen document: the merchant URL is present and the
    // claim path never appears.
    const response = await GET(browserRequest("198.51.100.231"), {
      params: Promise.resolve({ slug: SLUG }),
    });
    const body = await response.text();
    const hasMerchant = MERCHANT_PATTERN.test(body);
    const hasClaim = body.includes("/api/claim");
    const hasButton = body.includes("<button");
    check(
      "2 direct body has the merchant URL, no /api/claim, no claim button",
      response.status === 200 && hasMerchant && !hasClaim && !hasButton,
      `status=${response.status} hasMerchant=${hasMerchant} hasClaim=${hasClaim} hasButton=${hasButton}`,
    );

    const key = visitorKeyFromSetCookie(response.headers.get("set-cookie"));
    await cleanupProbeCampaign(campaign.campaignId, key === null ? [] : [key]);

    const redisDiff = await restoreRedisKeys(redisBefore);
    console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
  } catch (error) {
    const redisDiff = await restoreRedisKeys(redisBefore);
    console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
    await cleanupProbeCampaign(campaign.campaignId);
    throw error;
  }

  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }

  await disconnectRedis();
  await disconnectPrisma();
  process.exit(failures > 0 ? 1 : 0);
}

main().catch((error: unknown) => {
  total += 1;
  failures += 1;
  console.log(`FAIL  probe threw  ${error instanceof Error ? error.message : String(error)}`);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exit(1);
});
