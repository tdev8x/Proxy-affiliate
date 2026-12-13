import { GET as routeGET } from "@/app/r/[slug]/route";
import { GET as healthGET } from "@/app/api/health/route";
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
}

const SLUG = "probe-d10-coldstart";

type Ctx = { params: Promise<{ slug: string }> };
const ctx = (slug: string): Ctx => ({ params: Promise.resolve({ slug }) });

function browserReq(path: string): Request {
  return new Request(`http://localhost${path}`, {
    headers: {
      "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120 Safari/537.36",
      "accept-language": "en-US,en;q=0.9",
      "sec-fetch-mode": "navigate",
      "x-forwarded-for": "203.0.113.211",
    },
  });
}

async function run(): Promise<string[]> {
  const res = await routeGET(browserReq("/r/" + SLUG), ctx(SLUG));
  const body = await res.text();
  console.log("cold-start route status:", res.status);
  console.log("served real destinationUrl:", /https:\/\/shopee\.vn\/product\/\d+\/\d+/.test(body));
  console.log("not throttled (no 'Too many requests'):", !/Too many requests/.test(body));

  const health = await healthGET(browserReq("/api/health"));
  const json = (await health.json()) as {
    settingsDiagnostics: { redisFailures: number; postgresFailures: number; coldStartSkips: number };
  };
  console.log("health status:", health.status);
  console.log("coldStartSkips:", json.settingsDiagnostics.coldStartSkips);
  console.log("redisFailures:", json.settingsDiagnostics.redisFailures);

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
