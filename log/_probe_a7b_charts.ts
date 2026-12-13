// A7b gate — Dashboard charts (BarChart P99-trimmed ceiling + FunnelChart).
//
// Covers: computeBarScale matrix (all-zero, insufficient, 21-sample trim, zero-exclusion),
// computeFunnelStages (all present, missing, request 0, redirect > request), static contracts
// for BarChart / FunnelChart / page / dashboard.ts, the DB-backed funnel window filters,
// a self-detect comparator, and self-restore in finally.
//
// DB-backed: it inserts ClickLog rows with explicit cl_a7b_* ids (captured at insert time) and
// deletes exactly those ids in the finally, restoring the census to its pre-run snapshot.
// Timestamps are written with `to_timestamp(<epoch>) AT TIME ZONE 'UTC'` because Prisma maps
// DateTime to `timestamp(3)` WITHOUT time zone and the session TZ is Asia/Ho_Chi_Minh: a bare
// timestamptz would shift every row by +7h. Rows are anchored BACKWARDS from Date.now()
// (now - k*60_000) because getDashboardFunnel filters createdAt <= now.
//
// This probe NEVER calls getDashboardData (it reads settings through the Redis cache and would
// leave settings:* keys for _probe_d59_gate). It only reads DBSIZE and never writes Redis.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a7b_charts.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import { getDashboardFunnel } from "@/lib/admin/dashboard";
import { computeBarScale, computeFunnelStages, buildDayLabels } from "@/lib/admin/chart-metrics";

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

// Ids of every row this probe creates, captured at insert time, so finally deletes exactly its
// own rows and nothing else.
const probeClickIds: string[] = [];

type Census = {
  clickLog: number;
  visitorSession: number;
  dailyStat: number;
  campaign: number;
  affiliateLink: number;
  adminAuditLog: number;
  systemSetting: number;
  platformProfile: number;
  dbsize: number;
};

// Snapshot taken before any insert; P16 compares against it (never hardcodes ClickLog === 0).
let preCensus: Census | null = null;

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

async function insertClickLog(
  prisma: PrismaClient,
  id: string,
  stage: "REQUEST" | "LANDING_VIEW" | "REDIRECT",
  isValid: boolean,
  epochSeconds: number,
): Promise<void> {
  await prisma.$executeRaw`
    INSERT INTO "ClickLog" ("id","stage","isValid","rejectReason","ipHash","createdAt")
    VALUES (${id}, ${stage}::"ClickStage", ${isValid}, 'NONE'::"RejectReason", 'probe_a7b', to_timestamp(${epochSeconds}) AT TIME ZONE 'UTC')
  `;
  probeClickIds.push(id);
}

async function census(prisma: PrismaClient, redis: RedisClient): Promise<Census> {
  const [clickLog, visitorSession, dailyStat, campaign, affiliateLink, adminAuditLog, systemSetting, platformProfile, dbsize] =
    await Promise.all([
      prisma.clickLog.count(),
      prisma.visitorSession.count(),
      prisma.dailyStat.count(),
      prisma.campaign.count(),
      prisma.affiliateLink.count(),
      prisma.adminAuditLog.count(),
      prisma.systemSetting.count(),
      prisma.platformProfile.count(),
      redis.dbsize(),
    ]);
  return { clickLog, visitorSession, dailyStat, campaign, affiliateLink, adminAuditLog, systemSetting, platformProfile, dbsize };
}

// The funnel comparator reused by P13 and the P15 self-detect, so a fabricated expectation can
// be shown to fail the exact same predicate that the real measurement passes.
function funnelSevenComparator(funnel: { request: number; landingView: number; redirect: number; degraded: boolean }): boolean {
  return funnel.request === 1 && funnel.landingView === 1 && funnel.redirect === 1 && funnel.degraded === false;
}

async function runChecks(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  preCensus = await census(prisma, redis);

  const nowMs = Date.now();
  const atSec = (k: number): number => (nowMs - k * 60_000) / 1000;

  // ------------------------------------------------------------------ P0: host vs database clock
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
    record(ok, "(P0) Postgres and Node clocks agree within 60s", detail);
  }

  // ------------------------------------------------------------------ P1: all-zero
  {
    const scale = computeBarScale([0, 0, 0, 0, 0, 0, 0]);
    const ok =
      scale.allZero === true &&
      scale.ceiling === 0 &&
      scale.samples === 0 &&
      scale.overCount === 0 &&
      scale.clampIndices.length === 0;
    record(
      ok,
      "(P1) computeBarScale all-zero => ceiling 0, allZero, nothing clipped",
      `allZero=${scale.allZero} ceiling=${scale.ceiling} samples=${scale.samples} overCount=${scale.overCount} clamps=${scale.clampIndices.length}`,
    );
  }

  // ------------------------------------------------------------------ P2: 7 non-zero => insufficient
  {
    const scale = computeBarScale([3, 1, 4, 1, 5, 9, 2]);
    const ok = scale.samples === 7 && scale.insufficientData === true && scale.ceiling === 9 && scale.overCount === 0;
    record(
      ok,
      "(P2) 7 non-zero samples => insufficientData, ceiling = max, no clipping",
      `samples=${scale.samples} insufficientData=${scale.insufficientData} ceiling=${scale.ceiling} overCount=${scale.overCount}`,
    );
  }

  // ------------------------------------------------------------------ P3: 21 samples trim one
  {
    const scale = computeBarScale([...Array(20).fill(10), 1000]);
    const ok =
      scale.insufficientData === false &&
      scale.ceiling === 10 &&
      scale.overCount === 1 &&
      JSON.stringify(scale.clampIndices) === JSON.stringify([20]);
    record(
      ok,
      "(P3) 21 samples (20x10 + 1000) => ceiling 10, one clamped index 20",
      `insufficientData=${scale.insufficientData} ceiling=${scale.ceiling} overCount=${scale.overCount} clamps=${JSON.stringify(scale.clampIndices)}`,
    );
  }

  // ------------------------------------------------------------------ P4: zeros excluded
  {
    const scale = computeBarScale([...Array(20).fill(10), 1000, 0, 0, 0, 0, 0]);
    const ok = scale.samples === 21 && scale.ceiling === 10 && scale.overCount === 1;
    record(
      ok,
      "(P4) zeros excluded from the percentile sample",
      `samples=${scale.samples} ceiling=${scale.ceiling} overCount=${scale.overCount}`,
    );
  }

  // ------------------------------------------------------------------ P5: funnel all present
  {
    const rows = computeFunnelStages({ request: 100, landingView: 60, redirect: 30 });
    const ok =
      rows.length === 3 &&
      rows[0]?.key === "REQUEST" &&
      rows[1]?.key === "LANDING_VIEW" &&
      rows[2]?.key === "REDIRECT" &&
      rows[0]?.value === 100 &&
      rows[1]?.value === 60 &&
      rows[2]?.value === 30 &&
      rows[0]?.ratio === 1 &&
      rows[1]?.ratio === 0.6 &&
      rows[2]?.ratio === 0.3;
    record(
      ok,
      "(P5) funnel all stages present => 3 rows, ratios 1 / 0.6 / 0.3",
      `keys=${rows.map((r) => r.key).join("|")} values=${rows.map((r) => r.value).join("/")} ratios=${rows.map((r) => r.ratio).join("/")}`,
    );
  }

  // ------------------------------------------------------------------ P6: funnel missing stages
  {
    const partial = computeFunnelStages({ request: 5 });
    const nullInput = computeFunnelStages(null);
    const partialOk =
      partial.length === 3 &&
      partial[0]?.value === 5 &&
      partial[1]?.value === 0 &&
      partial[2]?.value === 0 &&
      partial[0]?.ratio === 1 &&
      partial[1]?.ratio === 0 &&
      partial[2]?.ratio === 0;
    const nullOk =
      nullInput.length === 3 &&
      nullInput.every((row) => row.value === 0 && row.ratio === null);
    record(
      partialOk && nullOk,
      "(P6) funnel missing stages => 3 rows with 0, ratios 0; null => all null",
      `partial=${partial.map((r) => r.value).join("/")} partialRatios=${partial.map((r) => r.ratio).join("/")} nullValues=${nullInput.map((r) => r.value).join("/")} nullAllNull=${nullInput.every((r) => r.ratio === null)}`,
    );
  }

  // ------------------------------------------------------------------ P7: request 0 => null ratios
  {
    const rows = computeFunnelStages({ request: 0, landingView: 7, redirect: 3 });
    const ok =
      rows.length === 3 &&
      rows.every((row) => row.ratio === null) &&
      rows.every((row) => Number.isFinite(row.value));
    record(
      ok,
      "(P7) funnel request 0 => ratios null, no NaN or Infinity",
      `ratios=${rows.map((r) => String(r.ratio)).join("/")} finite=${rows.every((r) => Number.isFinite(r.value))}`,
    );
  }

  // ------------------------------------------------------------------ P8: redirect > request flagged
  {
    const rows = computeFunnelStages({ request: 2, redirect: 5 });
    const redirectRow = rows[2];
    const requestRow = rows[0];
    const ok =
      redirectRow?.ratio === 2.5 &&
      redirectRow?.overRequest === true &&
      requestRow?.overRequest === false;
    record(
      ok,
      "(P8) funnel redirect > request is flagged, ratio not clamped",
      `redirectRatio=${String(redirectRow?.ratio)} redirectOver=${String(redirectRow?.overRequest)} requestOver=${String(requestRow?.overRequest)}`,
    );
  }

  // ------------------------------------------------------------------ P9: static BarChart
  {
    const source = stripComments(readSource("src/components/charts/BarChart.tsx"));
    const noUseClient = !source.includes('"use client"');
    const noHooks = !/useState|useEffect|useMemo|useRef/.test(source);
    const usesScale = source.includes("computeBarScale");
    const hasClampString = source.includes("▲ vượt ngưỡng: ");
    const hasInsufficient = source.includes("chưa đủ dữ liệu cho P99");
    const noMathMax = !source.includes("Math.max(");
    const noFetch = !source.includes("fetch(");
    const ok = noUseClient && noHooks && usesScale && hasClampString && hasInsufficient && noMathMax && noFetch;
    record(
      ok,
      "(P9) static BarChart: server-safe, uses computeBarScale, both mandatory strings",
      `useClient=${!noUseClient} hooks=${!noHooks} scale=${usesScale} clampStr=${hasClampString} insufficient=${hasInsufficient} mathMax=${!noMathMax} fetch=${!noFetch}`,
    );
  }

  // ------------------------------------------------------------------ P10: static FunnelChart + purity
  {
    const funnel = stripComments(readSource("src/components/charts/FunnelChart.tsx"));
    const metrics = stripComments(readSource("src/lib/admin/chart-metrics.ts"));
    const funnelOk = !funnel.includes('"use client"') && !/useState|useEffect|useMemo|useRef/.test(funnel);
    const metricsOk =
      !metrics.includes("server-only") &&
      !metrics.includes('"use client"') &&
      !metrics.includes("@/lib/db/") &&
      !metrics.includes("@/lib/settings/") &&
      !metrics.includes("Date.now()");
    record(
      funnelOk && metricsOk,
      "(P10) static FunnelChart + chart-metrics purity",
      `funnelUseClient=${funnel.includes('"use client"')} metricsServerOnly=${metrics.includes("server-only")} metricsDb=${metrics.includes("@/lib/db/")} metricsSettings=${metrics.includes("@/lib/settings/")} metricsDateNow=${metrics.includes("Date.now()")}`,
    );
  }

  // ------------------------------------------------------------------ P11: static page wiring
  {
    const source = stripComments(readSource("src/app/(admin)/admin/page.tsx"));
    const ok =
      source.includes("BarChart") &&
      source.includes("FunnelChart") &&
      source.includes("computeFunnelStages") &&
      source.includes("buildDayLabels") &&
      source.includes("labels={buildDayLabels(") &&
      source.includes("data.bucketTimezone") &&
      source.includes('export const dynamic = "force-dynamic"') &&
      !source.includes("Math.max(") &&
      !source.includes("Math.min(");
    record(
      ok,
      "(P11) static page wires both charts and the TZ from data",
      `bar=${source.includes("BarChart")} funnel=${source.includes("FunnelChart")} stages=${source.includes("computeFunnelStages")} tz=${source.includes("data.bucketTimezone")} dynamic=${source.includes('export const dynamic = "force-dynamic"')} mathMax=${source.includes("Math.max(")} mathMin=${source.includes("Math.min(")}`,
    );
  }

  // ------------------------------------------------------------------ P12: static dashboard.ts
  {
    const source = stripComments(readSource("src/lib/admin/dashboard.ts"));
    const ok =
      source.includes('DASHBOARD_BUCKET_TZ = REPORT_TIME_ZONE') &&
      source.includes("getDashboardFunnel") &&
      source.includes("bucketTimezone") &&
      !source.includes("writeAuditLog") &&
      !source.includes("$transaction") &&
      !source.includes(".create(") &&
      !source.includes(".update(") &&
      !source.includes(".delete(") &&
      !source.includes(".upsert(") &&
      !source.includes('from "react"') &&
      !source.includes('from "next/server"');
    record(
      ok,
      "(P12) static dashboard.ts: bucket TZ constant, funnel export, still read-only",
      `tz=${source.includes('DASHBOARD_BUCKET_TZ = REPORT_TIME_ZONE')} funnel=${source.includes("getDashboardFunnel")} bucketTz=${source.includes("bucketTimezone")} noWrites=${!(source.includes("writeAuditLog") || source.includes("$transaction") || source.includes(".create(") || source.includes(".update(") || source.includes(".delete(") || source.includes(".upsert("))} noReact=${!source.includes('from "react"')} noNextServer=${!source.includes('from "next/server"')}`,
    );
  }

  // ------------------------------------------------------------------ P13: DB funnel 1/1/1
  const requestRowId = "cl_a7b_req";
  {
    await insertClickLog(prisma, requestRowId, "REQUEST", true, atSec(1));
    await insertClickLog(prisma, "cl_a7b_land", "LANDING_VIEW", true, atSec(2));
    await insertClickLog(prisma, "cl_a7b_redir", "REDIRECT", true, atSec(3));
    const funnel = await getDashboardFunnel(7);
    const ok = funnelSevenComparator(funnel);
    record(
      ok,
      "(P13) DB: REQUEST + LANDING_VIEW + REDIRECT => funnel 1/1/1",
      `request=${funnel.request} landingView=${funnel.landingView} redirect=${funnel.redirect} degraded=${funnel.degraded}`,
    );
  }

  // ------------------------------------------------------------------ P14: window exclusion
  {
    await insertClickLog(prisma, "cl_a7b_invalid", "REQUEST", false, atSec(4));
    const minus8 = (nowMs - 8 * DAY_MS) / 1000;
    await insertClickLog(prisma, "cl_a7b_old", "REQUEST", true, minus8);

    const funnel7 = await getDashboardFunnel(7);
    const funnel14 = await getDashboardFunnel(14);
    const ok = funnel7.request === 1 && funnel7.landingView === 1 && funnel7.redirect === 1 && funnel14.request === 2;
    record(
      ok,
      "(P14) DB: invalid row and -8d row excluded from the 7-day funnel; 14-day request === 2",
      `f7=${funnel7.request}/${funnel7.landingView}/${funnel7.redirect} f14.request=${funnel14.request}`,
    );
  }

  // ------------------------------------------------------------------ P15: SELF-DETECT
  {
    const actual = await getDashboardFunnel(7);
    const fabricated = { ...actual, request: 999 };
    const fabricatedRejected = funnelSevenComparator(fabricated) === false;
    await prisma.$executeRaw`DELETE FROM "ClickLog" WHERE "id" = ${requestRowId}`;
    const afterDelete = await getDashboardFunnel(7);
    const ok = fabricatedRejected && afterDelete.request === 0;
    record(
      ok,
      "(P15) SELF-DETECT: fabricated request===999 fails the P13 comparator; deleting a row changes the count",
      `fabricatedRejected=${fabricatedRejected} afterDeleteRequest=${afterDelete.request}`,
    );
  }

  // ------------------------------------------------------------------ P16: day labels
  // Added by PM after review: BarChart takes optional labels, and without them the
  // "▲ vượt ngưỡng: N (DD/MM)" footnote loses the day identifier the design requires.
  {
    const three = buildDayLabels("2026-11-20T00:00:00.000Z", 3);
    const crossMonth = buildDayLabels("2026-01-29T17:00:00.000Z", 3);
    const degenerate = buildDayLabels("not-a-date", 3).length === 0 && buildDayLabels("2026-11-20T00:00:00.000Z", 0).length === 0;
    const ok =
      three.join(",") === "20/11,21/11,22/11" &&
      crossMonth.join(",") === "30/01,31/01,01/02" &&
      degenerate;
    record(
      ok,
      "(P16) buildDayLabels: DD/MM from windowStart in Vietnam, crosses month, degenerate input => []",
      `three=${three.join("|")} crossMonth=${crossMonth.join("|")} degenerate=${degenerate}`,
    );
  }
}

async function restore(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  for (const id of probeClickIds) {
    try {
      await prisma.$executeRaw`DELETE FROM "ClickLog" WHERE "id" = ${id}`;
    } catch (error: unknown) {
      console.log(`RESTORE clickLog delete failed for ${id}: ${errMsg(error)}`);
    }
  }

  let finalOk = false;
  let measured = "error";
  try {
    const after = await census(prisma, redis);
    const snapshot = preCensus;
    finalOk =
      snapshot !== null &&
      after.clickLog === snapshot.clickLog &&
      after.visitorSession === snapshot.visitorSession &&
      after.dailyStat === snapshot.dailyStat &&
      after.campaign === snapshot.campaign &&
      after.affiliateLink === snapshot.affiliateLink &&
      after.adminAuditLog === snapshot.adminAuditLog &&
      after.systemSetting === snapshot.systemSetting &&
      after.platformProfile === snapshot.platformProfile &&
      after.dbsize === snapshot.dbsize;
    measured = `clickLog=${after.clickLog}/${snapshot?.clickLog} visitorSession=${after.visitorSession}/${snapshot?.visitorSession} dailyStat=${after.dailyStat}/${snapshot?.dailyStat} campaign=${after.campaign}/${snapshot?.campaign} affiliateLink=${after.affiliateLink}/${snapshot?.affiliateLink} adminAuditLog=${after.adminAuditLog}/${snapshot?.adminAuditLog} systemSetting=${after.systemSetting}/${snapshot?.systemSetting} platformProfile=${after.platformProfile}/${snapshot?.platformProfile} dbsize=${after.dbsize}/${snapshot?.dbsize}`;
  } catch (error: unknown) {
    measured = `error: ${errMsg(error)}`;
  }
  record(
    finalOk,
    "(P17) residue restored: ClickLog back to pre-run count + census unchanged + Redis DBSIZE unchanged",
    measured,
  );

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
