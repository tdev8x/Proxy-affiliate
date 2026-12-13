import { PrismaClient } from "@prisma/client";

import { GET } from "@/app/r/[slug]/route";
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

const SLUG = "probe-d10-noquery";

const instrumented = new PrismaClient({ log: [{ emit: "event", level: "query" }] });
let queryCount = 0;
instrumented.$on("query", () => {
  queryCount += 1;
});
(globalThis as unknown as { affToolPrisma?: PrismaClient }).affToolPrisma = instrumented;

type Ctx = { params: Promise<{ slug: string }> };
const ctx = (slug: string): Ctx => ({ params: Promise.resolve({ slug }) });

function browserReq(path: string): Request {
  return new Request(`http://localhost${path}`, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
      "sec-fetch-mode": "navigate",
      "x-forwarded-for": "203.0.113.200",
    },
  });
}

async function run(): Promise<string[]> {
  queryCount = 0;
  const r1 = await GET(browserReq("/r/BAD_SLUG!"), ctx("BAD_SLUG!"));
  console.log(`malformed 'BAD_SLUG!' -> status=${r1.status} queries=${queryCount}`);

  queryCount = 0;
  const slug80 = "a".repeat(80);
  const r2 = await GET(browserReq(`/r/${slug80}`), ctx(slug80));
  console.log(`malformed 80x'a'     -> status=${r2.status} queries=${queryCount}`);

  queryCount = 0;
  const r3 = await GET(browserReq(`/r/${SLUG}`), ctx(SLUG));
  console.log(`CONTROL valid '${SLUG}' -> status=${r3.status} queries=${queryCount}`);

  const key = visitorKeyFromSetCookie(r3.headers.get("set-cookie"));
  return key === null ? [] : [key];
}

async function main(): Promise<void> {
  const redisBefore = await snapshotRedisKeys();
  const campaign = await ensureProbeCampaign(SLUG);
  let visitorKeys: string[] = [];
  try {
    visitorKeys = await run();
  } catch (e) {
    console.log(`probe threw: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  } finally {
    const redisDiff = await restoreRedisKeys(redisBefore);
    console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
    await cleanupProbeCampaign(campaign.campaignId, visitorKeys);
    await instrumented.$disconnect();
    process.exit(process.exitCode ?? 0);
  }
}

main();
