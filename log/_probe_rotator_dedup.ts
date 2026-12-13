// Exercise the real serve path with one returning visitor and two links.
import { randomUUID } from "node:crypto";

import { COOKIE_VISITOR_ID } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis } from "@/lib/db/redis";
import { deriveVisitorKey, mintVisitorValue } from "@/lib/visitor/identity";
import {
  browserHeaders, cleanupProbeCampaign, ensureProbeCampaign, randomIp,
  restoreRedisKeys, snapshotRedisKeys,
} from "./_probe_support";

process.loadEnvFile();
process.env.INTERSTITIAL_RENDER_MODE = "direct";
let total = 0;
let failures = 0;

async function main(): Promise<void> {
  const { GET } = await import("@/app/r/[slug]/route");
  const db = getPrisma();
  const slug = `probe-dedup-${randomUUID()}`;
  const a = "https://example.org/link-a";
  const b = "https://example.org/link-b";
  const fallback = "https://example.org/fallback";
  const cookie = mintVisitorValue();
  const visitorKey = deriveVisitorKey(cookie);
  const snapshot = await snapshotRedisKeys();
  const { campaignId, linkIds } = await ensureProbeCampaign(slug, [
    { label: "A", destinationUrl: a, weight: 100 },
    { label: "B", destinationUrl: b, weight: 0 },
  ]);

  async function check(label: string, expected: string): Promise<void> {
    const headers = browserHeaders(randomIp());
    headers.set("cookie", `${COOKIE_VISITOR_ID}=${cookie}`);
    const response = await GET(new Request(`http://localhost/r/${slug}`, { headers }), {
      params: Promise.resolve({ slug }),
    });
    const body = await response.text();
    const ok = response.status === 200 && body.includes(expected);
    total++;
    if (!ok) failures++;
    console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
  }

  try {
    await db.campaign.update({ where: { id: campaignId }, data: { fallbackUrl: fallback } });
    await check("fresh visitor receives A", a);
    await check("unseen B with zero weight cannot hide recent A", a);
    await db.affiliateLink.update({ where: { id: linkIds[1]! }, data: { weight: 1 } });
    await check("unseen B with positive weight takes priority", b);
    await db.visitorSession.update({ where: { visitorKey }, data: { recentLinkIds: linkIds } });
    await db.affiliateLink.update({ where: { id: linkIds[0]! }, data: { weight: 0 } });
    await check("all seen still returns the only eligible link", b);
    await db.affiliateLink.updateMany({ where: { campaignId }, data: { weight: 0 } });
    await check("all weights zero serves campaign fallback", fallback);
  } finally {
    try {
      await cleanupProbeCampaign(campaignId, [visitorKey]);
    } finally {
      await restoreRedisKeys(snapshot);
    }
  }
}

main().catch(() => {
  total++;
  failures++;
  console.error("FAIL dedup probe setup, execution or cleanup");
}).finally(async () => {
  await Promise.all([disconnectPrisma(), disconnectRedis()]);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = failures ? 1 : 0;
});
