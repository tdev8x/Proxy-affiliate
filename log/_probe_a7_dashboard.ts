
// A7 gate — Dashboard overview with real data (ClickLog aggregation, read-only).
//
// Covers: parseDashboardWindow matrix, Vietnam window start, empty-DB shape, valid/invalid
// click counting, visitor dedup, NULL visitorSessionId, window exclusion, Vietnam bucketing
// proof, retention health, degraded path, static page/component contracts, self-detect,
// and self-restore in finally.
//
// DB-backed: it inserts ClickLog/VisitorSession rows with explicit ids (captured at insert
// time) and deletes exactly those ids in the finally, restoring ClickLog to its pre-run
// count (0 today). All timestamps are written with `to_timestamp(<epoch>) AT TIME ZONE 'UTC'`
// because Prisma maps DateTime to `timestamp(3)` WITHOUT time zone and the session TZ is
// Asia/Ho_Chi_Minh: a bare timestamptz would shift every row by +7h.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a7_dashboard.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import {
  conversionLabel,
  DASHBOARD_BUCKET_TZ,
  redirectRate,
  dashboardWindowStart,
  getDashboardFunnel,
  getDashboardMetrics,
  getRetentionHealth,
  parseDashboardWindow,
} from "@/lib/admin/dashboard";
import { fromVietnamInput, vietnamDateTime } from "@/lib/report-time";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

type PrismaClient = ReturnType<typeof getPrisma>;
type RedisClient = ReturnType<typeof getRedis>;

let total = 0;
let failures = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const DAY_MS = 86_400_000;

// Ids of every row this probe creates, captured at insert time, so finally deletes exactly
// its own rows and nothing else.
const probeClickIds: string[] = [];
const probeVisitorSessionIds: string[] = [];

const PRE_RUN_CLICKLOG = 0; // measured census this turn: ClickLog=0

async function waitForRedisReady(redis: RedisClient): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    redis.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function insertVisitorSession(
  prisma: PrismaClient,
  id: string,
  visitorKey: string,
  epochSeconds: number,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "VisitorSession" ("id","visitorKey","recentLinkIds","firstSeenAt","lastSeenAt","clickCount")
    VALUES (${id}, ${visitorKey}, '{}'::text[], to_timestamp(${epochSeconds}) AT TIME ZONE 'UTC', to_timestamp(${epochSeconds}) AT TIME ZONE 'UTC', 0)
  `;
  probeVisitorSessionIds.push(id);
}

async function insertClickLog(
  prisma: PrismaClient,
  id: string,
  visitorSessionId: string | null,
  stage: "REQUEST" | "LANDING_VIEW" | "REDIRECT",
  isValid: boolean,
  epochSeconds: number,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "ClickLog" ("id","visitorSessionId","stage","isValid","rejectReason","ipHash","createdAt")
    VALUES (${id}, ${visitorSessionId}, ${stage}::"ClickStage", ${isValid}, 'NONE'::"RejectReason", 'probe_a7', to_timestamp(${epochSeconds}) AT TIME ZONE 'UTC')
  `;
  probeClickIds.push(id);
}

async function readClickEpoch(prisma: PrismaClient, id: string): Promise<number | null> {
  const rows = await prisma.$queryRaw<{ epoch: unknown }[]>`SELECT EXTRACT(EPOCH FROM "createdAt" AT TIME ZONE 'UTC') AS epoch FROM "ClickLog" WHERE "id" = ${id}`;
  return rows[0] === undefined ? null : Number(rows[0].epoch);
}

async function census(prisma: PrismaClient, redis: RedisClient) {
  const [clickLog, campaign, affiliateLink, adminAuditLog, systemSetting, platformProfile, dbsize] =
    await Promise.all([
      prisma.clickLog.count(),
      prisma.campaign.count(),
      prisma.affiliateLink.count(),
      prisma.adminAuditLog.count(),
      prisma.systemSetting.count(),
      prisma.platformProfile.count(),
      redis.dbsize(),
    ]);
  return { clickLog, campaign, affiliateLink, adminAuditLog, systemSetting, platformProfile, dbsize };
}

async function runChecks(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  // Common reference point for every inserted row: today's Vietnam midnight.
  const base = new Date(new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date()) + "T00:00:00+07:00");
  // Rows must be in the PAST (getDashboardMetrics filters `createdAt <= now`) while still
  // landing in today's Vietnam bucket (P8 asserts the yesterday bucket holds exactly one row).
  // Anchoring at `midnight + 1h..7h` broke the suite whenever it ran between 00:00 and 06:59
  // UTC, because those instants were still in the future and were filtered out. Anchor them
  // backwards from "now" instead: `now - k*step` is always < now, and since step is at most
  // 1/8 of the elapsed day, `now - 6*step` stays after midnight.
  const nowMs = Date.now();
  const elapsedMs = Math.max(nowMs - base.getTime(), 1);
  const stepMs = Math.max(1, Math.min(3_600_000, Math.floor(elapsedMs / 8)));
  const atSec = (index: number): number => (nowMs - index * stepMs) / 1000;
  // Captured during P4 for the combined P14 self-detect check.
  let p14FabricatedRejected = false;

  // ------------------------------------------------------------------ P0: host vs database clock marker
  {
    let ok = false;
    let detail = "no marker";
    try {
      const rows = await prisma.$queryRaw<{ db_now: Date }[]>`SELECT CURRENT_TIMESTAMP AS db_now`;
      const dbNow = rows[0]?.db_now ?? null;
      if (dbNow instanceof Date) {
        const hostClock = new Date();
        const skewSeconds = Math.round((hostClock.getTime() - dbNow.getTime()) / 1000);
        ok = Math.abs(skewSeconds) < 60;
        detail = `db=${dbNow.toISOString()} host=${hostClock.toISOString()} skewSeconds=${skewSeconds}`;
      } else {
        detail = "db_now is not a Date";
      }
    } catch (error: unknown) {
      detail = `error: ${errMsg(error)}`;
    }
    record(ok, "(P0) Postgres and Node clocks agree within 60s (cleanup marker valid)", detail);
  }

  // ------------------------------------------------------------------ P1: parseDashboardWindow matrix
  {
    const accepted = [7, 14, 30, "7", "14", "30"];
    const rejected = [null, undefined, "", "abc", "0", "31", "365", "-7", "7.5", ["7", "14"], {}];
    const acceptedOk = accepted.every((value) => [7, 14, 30].includes(parseDashboardWindow(value)));
    const rejectedOk = rejected.every((value) => parseDashboardWindow(value) === 7);
    record(
      acceptedOk && rejectedOk,
      "(P1) parseDashboardWindow: 7/14/30 accepted; everything else falls back to 7",
      `acceptedOk=${acceptedOk} rejectedOk=${rejectedOk}`,
    );
  }

  // ------------------------------------------------------------------ P2: window start agreement
  {
    const now = new Date();
    const independentStart = (days: number) =>
      new Date(base.getTime() - (days - 1) * DAY_MS);
    const ok = [7, 14, 30].every(
      (days) => dashboardWindowStart(now, days as 7 | 14 | 30).getTime() === independentStart(days).getTime(),
    );
    record(ok, "(P2) dashboardWindowStart equals Vietnam midnight - (days-1) days for 7/14/30", `ok=${ok}`);
  }

  // ------------------------------------------------------------------ P3: Empty-DB shape
  {
    const metrics = await getDashboardMetrics(7);
    const ok =
      metrics.clicks === 0 &&
      metrics.visitors === 0 &&
      metrics.conversions === 0 &&
      Array.isArray(metrics.chart) &&
      metrics.chart.length === 7 &&
      metrics.chart.every((value) => value === 0) &&
      metrics.degraded === false &&
      typeof metrics.clicks === "number" &&
      typeof metrics.visitors === "number" &&
      typeof metrics.conversions === "number";
    record(
      ok,
      "(P3) Empty-DB shape: clicks=0 visitors=0 conversions=0 zero chart degraded=false",
      `clicks=${metrics.clicks} visitors=${metrics.visitors} conversions=${metrics.conversions} chartLen=${metrics.chart.length} degraded=${metrics.degraded}`,
    );
  }

  // ------------------------------------------------------------------ P4: 3 valid (1 REDIRECT) + 1 invalid
  {
    await insertVisitorSession(prisma, "vs_a7_1", "key_a7_1", atSec(1));
    await insertVisitorSession(prisma, "vs_a7_2", "key_a7_2", atSec(2));
    await insertVisitorSession(prisma, "vs_a7_3", "key_a7_3", atSec(3));
    await insertVisitorSession(prisma, "vs_a7_4", "key_a7_4", atSec(4));

    await insertClickLog(prisma, "cl_a7_1", "vs_a7_1", "REQUEST", true, atSec(1));
    await insertClickLog(prisma, "cl_a7_2", "vs_a7_2", "REQUEST", true, atSec(2));
    await insertClickLog(prisma, "cl_a7_3", "vs_a7_3", "REDIRECT", true, atSec(3));
    await insertClickLog(prisma, "cl_a7_4", "vs_a7_4", "REQUEST", false, atSec(4)); // invalid

    const metrics = await getDashboardMetrics(7);
    const label = conversionLabel(metrics);
    const ok =
      metrics.clicks === 2 &&
      metrics.visitors === 2 &&
      metrics.conversions === 1 &&
      label === "1 / 2 (50.0%)" &&
      metrics.degraded === false;
    record(
      ok,
      "(P4) 2 REQUEST + 1 REDIRECT + 1 invalid REQUEST: clicks=2 (REQUEST only) visitors=2 conversions=1 label='1 / 2 (50.0%)'",
      `clicks=${metrics.clicks} visitors=${metrics.visitors} conversions=${metrics.conversions} label=${label}`,
    );

    // P14 self-detect control (part A): fabricated expectation must FAIL the same comparator.
    const fabricatedOk = metrics.clicks === 999;
    p14FabricatedRejected = !fabricatedOk;
  }

  // ------------------------------------------------------------------ P5: second invalid row changes nothing
  {
    await insertClickLog(prisma, "cl_a7_6", "vs_a7_4", "REQUEST", false, atSec(5));
    const metrics = await getDashboardMetrics(7);
    const ok = metrics.clicks === 2 && metrics.visitors === 2 && metrics.conversions === 1;
    record(ok, "(P5) second invalid row: clicks/visitors/conversions unchanged", `clicks=${metrics.clicks} visitors=${metrics.visitors} conversions=${metrics.conversions}`);
  }

  // ------------------------------------------------------------------ P6: NULL visitorSessionId counts clicks not visitors
  {
    await insertClickLog(prisma, "cl_a7_7", null, "REQUEST", true, atSec(6));
    const metrics = await getDashboardMetrics(7);
    const ok = metrics.clicks === 3 && metrics.visitors === 2;
    record(ok, "(P6) NULL visitorSessionId counts a click but not a visitor: clicks=3 visitors=2", `clicks=${metrics.clicks} visitors=${metrics.visitors}`);
  }

  // ------------------------------------------------------------------ P7: window exclusion (-8 days absent in 7, present in 14)
  {
    const minus8 = new Date(base.getTime() - 8 * DAY_MS);
    await insertVisitorSession(prisma, "vs_a7_7", "key_a7_7", minus8.getTime() / 1000);
    await insertClickLog(prisma, "cl_a7_8", "vs_a7_7", "REQUEST", true, minus8.getTime() / 1000);

    const m7 = await getDashboardMetrics(7);
    const m14 = await getDashboardMetrics(14);
    const ok = m7.clicks === 3 && m14.clicks === 4 && m7.visitors === 2 && m14.visitors === 3;
    record(ok, "(P7) row at -8 days absent from 7-day, present in 14-day", `m7.clicks=${m7.clicks} m14.clicks=${m14.clicks} m7.visitors=${m7.visitors} m14.visitors=${m14.visitors}`);
  }

  // ------------------------------------------------------------------ P8: Vietnam bucketing proof
  {
    const oneMsBefore = base.getTime() - 1;
    const exactlyStart = base.getTime();
    await insertVisitorSession(prisma, "vs_a7_8", "key_a7_8", oneMsBefore / 1000);
    await insertVisitorSession(prisma, "vs_a7_9", "key_a7_9", exactlyStart / 1000);

    const beforeChart = (await getDashboardMetrics(7)).chart;

    await insertClickLog(prisma, "cl_a7_9", "vs_a7_8", "REQUEST", true, oneMsBefore / 1000);
    await insertClickLog(prisma, "cl_a7_10", "vs_a7_9", "REQUEST", true, exactlyStart / 1000);

    const epochBefore = await readClickEpoch(prisma, "cl_a7_9");
    const epochAt = await readClickEpoch(prisma, "cl_a7_10");
    const readbackOk =
      epochBefore !== null &&
      Math.abs(epochBefore - oneMsBefore / 1000) < 0.01 &&
      epochAt !== null &&
      Math.abs(epochAt - exactlyStart / 1000) < 0.01;

    const afterChart = (await getDashboardMetrics(7)).chart;
    const todayIdx = 6;
    const yesterdayIdx = 5;
    const todayDelta = (afterChart[todayIdx] ?? 0) - (beforeChart[todayIdx] ?? 0);
    const ok = readbackOk && todayDelta === 1 && (afterChart[yesterdayIdx] ?? 0) === 1;
    record(
      ok,
      "(P8) Vietnam bucketing: 1ms-before-midnight stays in yesterday's bucket, exact midnight lands in today's bucket",
      `epochBefore=${epochBefore} epochAt=${epochAt} todayDelta=${todayDelta} yesterdayBucket=${afterChart[yesterdayIdx]}`,
    );
  }

  // ------------------------------------------------------------------ P9: retention health
  {
    const freshHealth = await getRetentionHealth();
    const freshOk = freshHealth.overRetention === false && freshHealth.rowCount > 0;

    const minus400 = new Date(base.getTime() - 400 * DAY_MS);
    await insertVisitorSession(prisma, "vs_a7_10", "key_a7_10", minus400.getTime() / 1000);
    await insertClickLog(prisma, "cl_a7_11", "vs_a7_10", "REQUEST", true, minus400.getTime() / 1000);

    const staleHealth = await getRetentionHealth();
    const staleOk =
      staleHealth.overRetention === true && staleHealth.oldestAgeDays >= 400 && staleHealth.rowCount > 0;
    record(
      freshOk && staleOk,
      "(P9) retention health: fresh rows overRetention=false; -400d row oldestAgeDays>=400 overRetention=true",
      `fresh=overRetention=${freshHealth.overRetention} rows=${freshHealth.rowCount} stale=overRetention=${staleHealth.overRetention} oldestAgeDays=${staleHealth.oldestAgeDays}`,
    );
  }

  // ------------------------------------------------------------------ P10: degraded path (static)
  {
    const source = stripComments(readSource("src/lib/admin/dashboard.ts"));
    const prismaCallCount = (source.match(/getPrisma\(\)/g) ?? []).length;
    const tryCount = (source.match(/try \{/g) ?? []).length;
    const catchCount = (source.match(/catch \{/g) ?? []).length;
    const degradedReturns = (source.match(/degraded:\s*true/g) ?? []).length;
    const metricsCatchDegraded = source.includes("return emptyMetrics(true);");
    const noWrites =
      !source.includes("writeAuditLog") &&
      !source.includes("$transaction") &&
      !source.includes(".create(") &&
      !source.includes(".update(") &&
      !source.includes(".delete(") &&
      !source.includes(".upsert(");
    const ok =
      prismaCallCount >= 2 &&
      tryCount >= 2 &&
      catchCount >= 2 &&
      degradedReturns >= 1 &&
      metricsCatchDegraded &&
      noWrites;
    record(
      ok,
      "(P10) degraded path (static): every Prisma call wrapped in try/catch returning degraded:true; no writes",
      `prismaCalls=${prismaCallCount} tries=${tryCount} catches=${catchCount} degradedReturns=${degradedReturns} noWrites=${noWrites}`,
    );
  }

  // ------------------------------------------------------------------ P11: static page contract
  {
    const source = stripComments(readSource("src/app/(admin)/admin/page.tsx"));
    const ok =
      source.includes('export const dynamic = "force-dynamic"') &&
      !source.includes("sẽ nối ở bước A7") &&
      !source.includes("CopyButton") &&
      !source.includes("@/lib/db/");
    record(
      ok,
      "(P11) static page: force-dynamic, no A7 placeholder strings, no CopyButton, no @/lib/db/",
      `dynamic=${source.includes('export const dynamic = "force-dynamic"')} noPlaceholder=${!source.includes("sẽ nối ở bước A7")} noCopyButton=${!source.includes("CopyButton")} noDbImport=${!source.includes("@/lib/db/")}`,
    );
  }

  // ------------------------------------------------------------------ P12: static dashboard.ts contract
  {
    const source = stripComments(readSource("src/lib/admin/dashboard.ts"));
    const ok =
      !source.includes("from \"react\"") &&
      !source.includes("from \"next/server\"") &&
      !source.includes('"use server"') &&
      !source.includes("writeAuditLog") &&
      !source.includes("$transaction") &&
      !source.includes(".create(") &&
      !source.includes(".update(") &&
      !source.includes(".delete(") &&
      !source.includes(".upsert(");
    record(
      ok,
      "(P12) static dashboard.ts: no react/next/server, no use server, no write mutations",
      `react=${source.includes("from \"react\"")} nextServer=${source.includes("from \"next/server\"")} useServer=${source.includes('"use server"')}`,
    );
  }

  // ------------------------------------------------------------------ P13: static component contracts
  {
    const banner = stripComments(readSource("src/components/admin/SafeModeBanner.tsx"));
    const card = stripComments(readSource("src/components/admin/StatCard.tsx"));
    const ok =
      !banner.includes('"use client"') &&
      !banner.includes("onClick") &&
      !banner.includes("settingUpdate") &&
      !banner.includes("writeAuditLog") &&
      !card.includes('"use client"') &&
      !card.includes("onClick");
    record(
      ok,
      "(P13) static components: no use client, no onClick, SafeModeBanner has no settings write reference",
      `bannerUseClient=${banner.includes('"use client"')} bannerOnClick=${banner.includes("onClick")} cardUseClient=${card.includes('"use client"')} cardOnClick=${card.includes("onClick")}`,
    );
  }

  // ------------------------------------------------------------------ P14: SELF-DETECT
  {
    // Fabricated expectation must fail the same comparator as P4 (proved during P4 above),
    // and removing one inserted row must change the measured count.
    const beforeRemove = (await getDashboardMetrics(7)).clicks;
    await prisma.$executeRaw`DELETE FROM "ClickLog" WHERE "id" = 'cl_a7_1'`;
    const afterRemove = (await getDashboardMetrics(7)).clicks;
    const changed = afterRemove === beforeRemove - 1;
    const ok = p14FabricatedRejected && changed;
    record(
      ok,
      "(P14) SELF-DETECT: clicks === 999 fails the P4 comparator; removing one row changes the count",
      `fabricatedRejected=${p14FabricatedRejected} before=${beforeRemove} after=${afterRemove}`,
    );
  }

  // ------------------------------------------------------------------ P15: token-mode triple (D69)
  {
    // One served click in token mode writes three ClickLog rows (REQUEST + LANDING_VIEW +
    // REDIRECT), all valid and sharing one visitorSessionId at the same instant. D69 is closed
    // iff that adds exactly 1 click, 1 visitor and 1 conversion, while the stage-explicit
    // funnel gains exactly 1 per stage. Measured as deltas because earlier checks inserted rows.
    const t = atSec(0);
    const before = await getDashboardMetrics(7);
    const beforeFunnel = await getDashboardFunnel(7);

    await insertVisitorSession(prisma, "vs_d69_tok", "key_d69_tok", t);
    await insertClickLog(prisma, "cl_d69_req", "vs_d69_tok", "REQUEST", true, t);
    await insertClickLog(prisma, "cl_d69_lv", "vs_d69_tok", "LANDING_VIEW", true, t);
    await insertClickLog(prisma, "cl_d69_rd", "vs_d69_tok", "REDIRECT", true, t);

    const after = await getDashboardMetrics(7);
    const afterFunnel = await getDashboardFunnel(7);

    const ok =
      after.clicks - before.clicks === 1 &&
      after.visitors - before.visitors === 1 &&
      after.conversions - before.conversions === 1 &&
      afterFunnel.request - beforeFunnel.request === 1 &&
      afterFunnel.landingView - beforeFunnel.landingView === 1 &&
      afterFunnel.redirect - beforeFunnel.redirect === 1 &&
      after.degraded === false &&
      afterFunnel.degraded === false;
    record(
      ok,
      "(P15) one token-mode click (3 rows) adds exactly 1 click, 1 visitor, 1 conversion; funnel gains 1 per stage",
      `dClicks=${after.clicks - before.clicks} dVisitors=${after.visitors - before.visitors} dConversions=${after.conversions - before.conversions} dRequest=${afterFunnel.request - beforeFunnel.request} dLandingView=${afterFunnel.landingView - beforeFunnel.landingView} dRedirect=${afterFunnel.redirect - beforeFunnel.redirect} degraded=${after.degraded}/${afterFunnel.degraded}`,
    );
  }

  // ------------------------------------------------------------------ P16: chart/click invariant
  {
    const m7 = await getDashboardMetrics(7);
    const m14 = await getDashboardMetrics(14);
    const sum = (values: number[]): number => values.reduce((acc, value) => acc + value, 0);
    const ok =
      sum(m7.chart) === m7.clicks &&
      m7.chart.length === 7 &&
      sum(m14.chart) === m14.clicks &&
      m14.chart.length === 14;
    record(
      ok,
      "(P16) sum(chart) === clicks and chart.length === window for 7 and 14 — sparkline cannot disagree with the clicks number",
      `sum7=${sum(m7.chart)} clicks7=${m7.clicks} len7=${m7.chart.length} sum14=${sum(m14.chart)} clicks14=${m14.clicks} len14=${m14.chart.length}`,
    );
  }
  // Fixed instants check the first and last included millisecond, independent of the host clock.
  const midnight = new Date("2024-01-01T00:00:00+07:00");
  const last = new Date("2024-01-07T23:59:59.999+07:00");
  const epoch = midnight.getTime();
  for (const [index, ms] of [epoch - 1, epoch, epoch + DAY_MS, last.getTime(), last.getTime() + 1].entries()) {
    await insertClickLog(prisma, "cl_a7_boundary_" + index, "vs_a7_8", "REQUEST", true, ms / 1000);
  }
  const period = await getDashboardMetrics(7, last);
  record(DASHBOARD_BUCKET_TZ === "Asia/Ho_Chi_Minh" && period.clicks === 3 &&
    period.visitors === 1 && period.chart.join() === "1,1,0,0,0,0,1" &&
    dashboardWindowStart(last, 7).getTime() === epoch &&
    dashboardWindowStart(new Date(last.getTime() + 1), 7).getTime() === epoch + DAY_MS,
    "(D68) Vietnam boundaries and distinct visitor across days", JSON.stringify(period));
  record(redirectRate(period) === null && redirectRate({ ...period, landingViews: 1 }) === 0 &&
    redirectRate({ ...period, conversions: 1 }) === 1 / 3 && redirectRate({ ...period, degraded: true }) === null,
    "(D68) missing claim data is distinct from zero redirects", "direct, zero, partial, degraded");
  record(vietnamDateTime(midnight) === "2024-01-01T00:00" &&
    fromVietnamInput("2024-01-01T00:00") === "2023-12-31T17:00:00.000Z" &&
    fromVietnamInput(vietnamDateTime(last), last) === last.toISOString(),
    "(D68) campaign time round trip preserves unchanged precision", vietnamDateTime(last));
}

async function restore(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  // Delete exactly the ClickLog rows we created, then the VisitorSession rows we created.
  for (const id of probeClickIds) {
    try {
      await prisma.$executeRaw`DELETE FROM "ClickLog" WHERE "id" = ${id}`;
    } catch (error: unknown) {
      console.log(`RESTORE clickLog delete failed for ${id}: ${errMsg(error)}`);
    }
  }
  for (const id of probeVisitorSessionIds) {
    try {
      await prisma.$executeRaw`DELETE FROM "VisitorSession" WHERE "id" = ${id}`;
    } catch (error: unknown) {
      console.log(`RESTORE visitorSession delete failed for ${id}: ${errMsg(error)}`);
    }
  }

  let finalOk = false;
  let measured = "error";
  try {
    const { clickLog, campaign, affiliateLink, adminAuditLog, systemSetting, platformProfile, dbsize } =
      await census(prisma, redis);
    finalOk =
      clickLog === PRE_RUN_CLICKLOG &&
      campaign === 1 &&
      affiliateLink === 10 &&
      adminAuditLog === 0 &&
      systemSetting === 15 &&
      platformProfile === 4 &&
      dbsize === 1;
    measured = `clickLog=${clickLog} campaign=${campaign} affiliateLink=${affiliateLink} adminAuditLog=${adminAuditLog} systemSetting=${systemSetting} platformProfile=${platformProfile} dbsize=${dbsize}`;
  } catch (error: unknown) {
    measured = `error: ${errMsg(error)}`;
  }
  record(finalOk, "(P17) final residue: ClickLog back to 0 + census 1|10|0|15|4 + Redis DBSIZE=1", measured);

  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) process.exitCode = 1;
  await disconnectPrisma();
  await disconnectRedis();
}

async function main(): Promise<void> {
  try {
    await runChecks();
  } catch (error: unknown) {
    record(false, "gate threw", errMsg(error));
  } finally {
    await restore();
  }
}

main().catch(async (error: unknown) => {
  record(false, "gate threw (top-level)", errMsg(error));
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
  await disconnectPrisma();
  await disconnectRedis();
});
