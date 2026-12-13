// Privacy proof: a real route response never contains the raw client IP or the full UA.
// Run: node --conditions=react-server --import tsx log/_probe_d10_privacy.ts
import { GET } from "@/app/r/[slug]/route";
import { disconnectPrisma } from "@/lib/db/prisma";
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
  /* env already present */
}

// Dedicated probe campaign, never "demo": the request must be a real 200 serve (so the body
// is the real interstitial), and this slug keeps its residue separable and removable.
const SLUG = "probe-d10-privacy";

type Ctx = { params: Promise<{ slug: string }> };
const ctx = (slug: string): Ctx => ({ params: Promise.resolve({ slug }) });

const RAW_IP = "198.51.100.77";
const FULL_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) SECRET-UA-MARKER-9f3a2b Chrome/120 Safari/537.36";

const req = new Request(`http://localhost/r/${SLUG}`, {
  headers: {
    "user-agent": FULL_UA,
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": RAW_IP,
  },
});

async function run(): Promise<string[]> {
  const res = await GET(req, ctx(SLUG));
  const body = await res.text();
  console.log("status:", res.status);
  console.log("body contains raw IP", RAW_IP, "?", body.includes(RAW_IP));
  console.log("body contains full UA ?", body.includes(FULL_UA));
  console.log("body contains UA marker 'SECRET-UA-MARKER-9f3a2b' ?", body.includes("SECRET-UA-MARKER-9f3a2b"));

  const key = visitorKeyFromSetCookie(res.headers.get("set-cookie"));
  return key === null ? [] : [key];
}

async function main(): Promise<void> {
  const redisBefore = await snapshotRedisKeys();
  const campaign = await ensureProbeCampaign(SLUG);
  let visitorKeys: string[] = [];
  try {
    visitorKeys = await run();
  } catch (e) {
    console.log("probe threw:", e instanceof Error ? e.message : String(e));
    process.exitCode = 1;
  } finally {
    const redisDiff = await restoreRedisKeys(redisBefore);
    console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
    await cleanupProbeCampaign(campaign.campaignId, visitorKeys);
    await disconnectPrisma();
    process.exit(process.exitCode ?? 0);
  }
}

main();
