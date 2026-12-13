// D3.2a — kill-switch proof, TOKEN phase (INTERSTITIAL_RENDER_MODE="token").
//
// The env layer memoises on the first getEnv() call, so this must be a separate process
// from _probe_d32a_direct.ts: the switch is set below, before the route/env modules are
// imported, which is exactly the "set in process.env before the first getEnv()" condition.
//
// Run: npx tsx --conditions=react-server log/_probe_d32a_token.ts
try {
  process.loadEnvFile();
} catch {
  /* env already present */
}
process.env.INTERSTITIAL_RENDER_MODE = "token";

import {
  cleanupProbeCampaign,
  ensureProbeCampaign,
  restoreRedisKeys,
  snapshotRedisKeys,
  visitorKeyFromSetCookie,
} from "./_probe_support";

// Dedicated probe campaign, never "demo". Two token-mode requests (ipA and ipB) each mint a
// VisitorSession; the probe deletes its ClickLog rows by ipHash itself, so cleanup captures
// the implied visitorKeys from each Set-Cookie to remove those sessions exactly.
const SLUG = "probe-d32a-token";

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

type RouteContext = { params: Promise<{ slug: string }> };

function stripScripts(html: string): string {
  return html.replace(/<script>[\s\S]*?<\/script>/g, "");
}

async function main(): Promise<void> {
  const redisBefore = await snapshotRedisKeys();
  const { GET } = await import("@/app/r/[slug]/route");
  const { getEnv } = await import("@/lib/config/env");
  const { getRedis, disconnectRedis } = await import("@/lib/db/redis");
  const { getPrisma, disconnectPrisma } = await import("@/lib/db/prisma");
  const { getSettings } = await import("@/lib/settings/read");
  const { hashIp } = await import("@/lib/click-log/record");
  const { renderInterstitial } = await import("@/lib/rotator/render");
  const { mintLinkToken, verifyLinkToken } = await import("@/lib/security/token");

  const redis = getRedis();
  if (redis.status !== "ready") {
    await new Promise<void>((resolve) => {
      if (redis.status === "ready") return resolve();
      redis.once("ready", () => resolve());
    });
  }
  const prisma = getPrisma();

  check(
    "(setup) INTERSTITIAL_RENDER_MODE is visible as token to getEnv()",
    getEnv().INTERSTITIAL_RENDER_MODE === "token",
    `mode=${getEnv().INTERSTITIAL_RENDER_MODE}`,
  );

  const campaign = await ensureProbeCampaign(SLUG);
  const visitorKeys: string[] = [];
  try {

  // ------------------------------------------------------------------
  // 3, 4, 5, 6 — one token-mode request, then inspect what it served and wrote
  // ------------------------------------------------------------------
  const ipA = "198.51.100.241";
  const ipHashA = hashIp(ipA);
  const ctx: RouteContext = { params: Promise.resolve({ slug: SLUG }) };

  await prisma.clickLog.deleteMany({ where: { ipHash: ipHashA } });

  const responseA = await GET(browserRequest(ipA), ctx);
  const keyA = visitorKeyFromSetCookie(responseA.headers.get("set-cookie"));
  if (keyA !== null) visitorKeys.push(keyA);
  const bodyA = await responseA.text();
  const rowsA = await prisma.clickLog.findMany({
    where: { ipHash: ipHashA },
    select: { linkId: true },
  });
  const linkIdA = rowsA.length === 1 ? rowsA[0]?.linkId ?? null : null;
  const linkA =
    linkIdA === null
      ? null
      : await prisma.affiliateLink.findUnique({ where: { id: linkIdA } });
  const destinationA = linkA?.destinationUrl ?? "";
  const originA = destinationA.length > 0 ? new URL(destinationA).origin : "";

  // 3 — no destination, not even the merchant origin, anywhere in the token document.
  check(
    "3 token body has zero merchant-origin and zero destinationUrl occurrences",
    originA.length > 0 && !bodyA.includes(originA) && !bodyA.includes(destinationA),
    `origin=${originA} originHits=${bodyA.includes(originA)} destinationHits=${bodyA.includes(destinationA)}`,
  );

  // 4 — the document carries the claim path and the manual fallback button.
  check(
    "4 token body has /api/claim and a <button",
    bodyA.includes("/api/claim") && bodyA.includes("<button"),
    `hasClaim=${bodyA.includes("/api/claim")} hasButton=${bodyA.includes("<button")}`,
  );

  // 5 — the destination is not hidden in markup either: strip every <script> block first.
  const markupOnly = stripScripts(bodyA);
  check(
    "5 script-stripped token body still has zero merchant URLs",
    markupOnly.length > 0 &&
      !markupOnly.includes(originA) &&
      !markupOnly.includes(destinationA) &&
      !MERCHANT_PATTERN.test(markupOnly),
    `markupLength=${markupOnly.length} originHits=${markupOnly.includes(originA)} destinationHits=${markupOnly.includes(destinationA)}`,
  );

  // 6 — bookkeeping is unchanged by the mint: exactly one ClickLog row for the request.
  check(
    "6 token-mode request writes exactly 1 ClickLog row",
    responseA.status === 200 && rowsA.length === 1,
    `status=${responseA.status} clickLogRows=${rowsA.length} linkId=${linkIdA ?? "none"}`,
  );

  // ------------------------------------------------------------------
  // 7 — a rejected single-use marker (stored:false) falls through to direct
  // ------------------------------------------------------------------
  const ipB = "198.51.100.242";
  const ipHashB = hashIp(ipB);
  await prisma.clickLog.deleteMany({ where: { ipHash: ipHashB } });

  const settings = await getSettings(["interstitial_delay_ms", "interstitial_copy", "hidden_tab_timeout_s"] as const);
  const client = getRedis();
  const originalSet = client.set;
  let patchedResponse: Response | null = null;
  let patchedBody = "";
  try {
    (client as unknown as { set: unknown }).set = () => {
      throw new Error("simulated redis rejection");
    };
    patchedResponse = await GET(browserRequest(ipB), ctx);
    patchedBody = await patchedResponse.text();
  } finally {
    (client as unknown as { set: unknown }).set = originalSet;
  }

  const keyB = visitorKeyFromSetCookie(patchedResponse?.headers.get("set-cookie") ?? null);
  if (keyB !== null) visitorKeys.push(keyB);

  const rowsB = await prisma.clickLog.findMany({
    where: { ipHash: ipHashB },
    select: { linkId: true },
  });
  const linkIdB = rowsB.length === 1 ? rowsB[0]?.linkId ?? null : null;
  const linkB =
    linkIdB === null
      ? null
      : await prisma.affiliateLink.findUnique({ where: { id: linkIdB } });
  const expectedDirect =
    linkB === null
      ? ""
      : renderInterstitial({
          destinationUrl: linkB.destinationUrl,
          delayMs: settings.interstitial_delay_ms,
          hiddenTimeoutSeconds: settings.hidden_tab_timeout_s,
          copy: settings.interstitial_copy,
          title: "Redirecting…",
        });
  check(
    "7 stored:false falls through to a 200 direct document, byte-identical",
    patchedResponse !== null &&
      patchedResponse.status === 200 &&
      expectedDirect.length > 0 &&
      patchedBody === expectedDirect &&
      MERCHANT_PATTERN.test(patchedBody),
    `status=${patchedResponse?.status ?? "none"} bytes=${patchedBody.length} expectedBytes=${expectedDirect.length} identical=${patchedBody === expectedDirect} hasMerchant=${MERCHANT_PATTERN.test(patchedBody)}`,
  );

  // ------------------------------------------------------------------
  // 8 — mint/verify round trip: the served token is single-use
  // ------------------------------------------------------------------
  const minted = await mintLinkToken(linkIdA ?? "probe-link", "probe-visitor-key", 90);
  const first = await verifyLinkToken(minted.token, "probe-visitor-key");
  const second = await verifyLinkToken(minted.token, "probe-visitor-key");
  check(
    "8 mint+verify round trip: ok then consumed",
    minted.stored && first.status === "ok" && second.status === "consumed",
    `stored=${minted.stored} first=${first.status} second=${second.status}`,
  );

  await prisma.clickLog.deleteMany({ where: { ipHash: ipHashA } });
  await prisma.clickLog.deleteMany({ where: { ipHash: ipHashB } });

  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
} finally {
  const redisDiff = await restoreRedisKeys(redisBefore);
  console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
  await cleanupProbeCampaign(campaign.campaignId, visitorKeys);
  await disconnectRedis();
  await disconnectPrisma();
}

process.exit(process.exitCode ?? 0);
}

main().catch((error: unknown) => {
  total += 1;
  failures += 1;
  console.log(`FAIL  probe threw  ${error instanceof Error ? error.message : String(error)}`);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exit(1);
});
