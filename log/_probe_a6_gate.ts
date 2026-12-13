// A6 gate — /admin/settings maintenance library (DECISION-E window + preview/apply + cache
// sync). Real-DB inject -> preview -> apply -> restore cycle, plus static assertions on the
// three new source files. Creates its own probe campaign/link/ClickLog/DailyStat rows and
// restores the baseline (ClickLog=0 / VisitorSession=0 / DailyStat=0 / Campaign=1 /
// AffiliateLink=10 / rl:rej:* 0 / cfgver:counter = original).
//
// Run: npx.cmd tsx --conditions=react-server log/_probe_a6_gate.ts
//
// Exactly 12 checks; TOTAL=12/FAILURES=0 is the expected result.
//
// D57 DEFECT GUARD: the probe days are NOT the real "today", so a real rl:rej:* /
// rl:ip:day:* key can never collide with the probe's days.
//   NOW        = 2026-06-15T10:00Z
//   DAY_FRESH  = 2026-04-20  (overdue, NEVER rolled up -> the "never rolled up" subject)
//   DAY_ROLLED = 2026-04-11  (overdue, pre-seeded DailyStat -> the "already rolled up" subject)
//   DAY_RECENT = 2026-06-14  (inside the 30-day window -> must be KEPT)
//   DAY_SELFTEST = 2026-04-21 (overdue, used only by the (A10) planRetention self-test)
//
// D60 GATE STAGING: DAY_ROLLED (2026-04-11) is OLDER than DAY_FRESH (2026-04-20). To let
// (A2) observe "fromDay = the oldest CLICK day" on a never-rolled-up day, the DAY_ROLLED
// ClickLog rows are created AFTER (A3); from (A4) on, both days carry rows. Pre-seeding only
// DAY_ROLLED (never DAY_FRESH) is the whole point: the old probe seeded DAY_OLD and thereby
// masked D60.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import {
  MAX_BACKFILL_DAYS,
  MAX_DAYS_PER_RUN,
  applyMaintenance,
  assembleMaintenanceWindow,
  previewMaintenance,
  syncSettingsCache,
} from "@/lib/analytics/maintenance";
import { dailyStatId } from "@/lib/analytics/rollup";
import { dayKeyOf, dayKeyToUtcMs, planRetention } from "@/lib/analytics/retention";
import { rejectCounterKey } from "@/lib/anti-spam/reject-counter";
import type { CountableRejectReason } from "@/lib/anti-spam/reject-counter";
import {
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_REJECT_COUNTER,
  REDIS_KEY_PREFIX_SETTING,
  REDIS_KEY_VERSION_COUNTER,
} from "@/lib/config/constants";
import { SETTING_KEYS } from "@/lib/settings/registry";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const MS_PER_DAY = 86_400_000;
const HOUR_MS = 3_600_000;
const NOW = new Date("2026-06-15T10:00:00.000Z");
const DAY_FRESH = "2026-04-20";
const DAY_ROLLED = "2026-04-11";
const DAY_RECENT = "2026-06-14";
const DAY_SELFTEST = "2026-04-21";
const SLUG = "probe-a6-gate";
const REASONS: readonly CountableRejectReason[] = [
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "OUT_OF_WINDOW",
];

let failures = 0;
let total = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

const dayStart = (day: string): Date => new Date(dayKeyToUtcMs(day));
const dayEnd = (day: string): Date => new Date(dayKeyToUtcMs(day) + MS_PER_DAY);

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  const sa = new Set(a);
  const sb = new Set(b);
  if (sa.size !== sb.size) return false;
  for (const value of sa) {
    if (!sb.has(value)) return false;
  }
  return true;
}

async function countClicksOnDay(day: string): Promise<number> {
  return getPrisma().clickLog.count({
    where: { createdAt: { gte: dayStart(day), lt: dayEnd(day) } },
  });
}

async function countDailyOnDay(day: string): Promise<number> {
  return getPrisma().dailyStat.count({
    where: { day: { gte: dayStart(day), lt: dayEnd(day) } },
  });
}

async function waitForRedisReady(): Promise<void> {
  const redis = getRedis();
  if (redis.status === "ready") {
    return;
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    redis.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function scanCount(pattern: string): Promise<number> {
  const redis = getRedis();
  let cursor = "0";
  let count = 0;
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
    cursor = next;
    count += batch.length;
  } while (cursor !== "0");
  return count;
}

function rejectKeysForDay(day: string): string[] {
  return REASONS.map((reason) => rejectCounterKey(reason, day));
}

async function probeCampaign() {
  return getPrisma().campaign.findUnique({ where: { slug: SLUG } });
}

async function setupProbe(): Promise<{ campaignId: string; linkId: string }> {
  const prisma = getPrisma();
  const campaign = await prisma.campaign.create({
    data: {
      slug: SLUG,
      name: `probe ${SLUG}`,
      isActive: true,
      startAt: null,
      endAt: null,
      timezone: "Asia/Ho_Chi_Minh",
      fallbackUrl: null,
      preferredTags: [],
    },
  });
  const link = await prisma.affiliateLink.create({
    data: {
      campaignId: campaign.id,
      label: "A6",
      destinationUrl: "https://shopee.vn/product/6000/6000",
      urlHash: "a6-gate-link",
      provider: "SHOPEE",
      weight: 100,
      isActive: true,
      role: "DEAL",
      archivedAt: null,
      tags: [],
    },
  });
  // Pre-existing rollup evidence for DAY_ROLLED ONLY. DAY_FRESH must have NO DailyStat row:
  // that seed was the D60 mask. With DAY_ROLLED already in rolledUpDays, a preview that
  // forgets the rollupPlan.days union still classifies DAY_ROLLED as a candidate, so the
  // defect only shows up on DAY_FRESH.
  await prisma.dailyStat.create({
    data: { id: dailyStatId(DAY_ROLLED, link.id), day: dayStart(DAY_ROLLED), validClicks: 1 },
  });
  return { campaignId: campaign.id, linkId: link.id };
}

async function createClick(input: {
  campaignId: string;
  linkId: string;
  createdAt: Date;
  ipTag: string;
}): Promise<void> {
  await getPrisma().clickLog.create({
    data: {
      campaignId: input.campaignId,
      linkId: input.linkId,
      visitorSessionId: null,
      stage: "REQUEST",
      isValid: true,
      rejectReason: "NONE",
      platform: "SHOPEE",
      linkRole: "DEAL",
      ipHash: input.ipTag,
      userAgentHash: null,
      countryCode: null,
      createdAt: input.createdAt,
    },
  });
}

/**
 * Removes everything this probe could have created, in a fixed order: campaign-scoped
 * ClickLog -> AffiliateLink -> Campaign -> DailyStat ids ds:<day>:* for the three probe days
 * -> the probe-day reject keys -> restore the settings key + cfgver:counter. It NEVER touches
 * rl:ip:day:* / rl:ip:min:* / tok:* of real days (that is D57/D58's fault, not repeated here).
 */
async function cleanupProbe(args: {
  cfgverOriginal: string | null;
  settingsOriginal: string | null;
}): Promise<void> {
  const prisma = getPrisma();
  const campaign = await probeCampaign();
  if (campaign !== null) {
    await prisma.clickLog.deleteMany({ where: { campaignId: campaign.id } });
    await prisma.affiliateLink.deleteMany({ where: { campaignId: campaign.id } });
    await prisma.campaign.delete({ where: { id: campaign.id } });
  }

  for (const day of [DAY_FRESH, DAY_ROLLED, DAY_RECENT]) {
    await prisma.dailyStat.deleteMany({ where: { id: { startsWith: `ds:${day}:` } } });
  }

  const redis = getRedis();
  for (const day of [DAY_FRESH, DAY_ROLLED, DAY_RECENT]) {
    await redis.del(...rejectKeysForDay(day));
  }

  const settingsKey = `${REDIS_KEY_PREFIX_SETTING}${SETTING_KEYS[0]}`;
  if (args.settingsOriginal === null) {
    await redis.del(settingsKey);
  } else {
    await redis.set(settingsKey, args.settingsOriginal);
  }

  if (args.cfgverOriginal === null) {
    await redis.del(REDIS_KEY_VERSION_COUNTER);
  } else {
    await redis.set(REDIS_KEY_VERSION_COUNTER, args.cfgverOriginal);
  }
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

async function main(): Promise<void> {
  await waitForRedisReady();

  const prisma = getPrisma();
  const redis = getRedis();
  const cfgverOriginal = await redis.get(REDIS_KEY_VERSION_COUNTER);
  const settingsKey = `${REDIS_KEY_PREFIX_SETTING}${SETTING_KEYS[0]}`;
  const settingsOriginal = await redis.get(settingsKey);

  // ---------------------------------------------------------------- PRECONDITION
  // The probe must never act on somebody else's data. If the baseline is dirty, print the
  // measured values and abort WITHOUT touching anything.
  const preClicks = await prisma.clickLog.count();
  const preVisitors = await prisma.visitorSession.count();
  const preDaily = await prisma.dailyStat.count();
  const preRejectKeys = await scanCount(`${REDIS_KEY_PREFIX_REJECT_COUNTER}*`);
  if (preClicks !== 0 || preVisitors !== 0 || preDaily !== 0 || preRejectKeys !== 0) {
    total += 1;
    failures += 1;
    console.log(
      `FAIL  (PRECONDITION) baseline dirty — ClickLog=${preClicks} VisitorSession=${preVisitors} DailyStat=${preDaily} rl:rej=${preRejectKeys}`,
    );
    console.log("ABORT: probe refuses to act on data it did not create.");
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    process.exitCode = 1;
    await disconnectPrisma();
    await disconnectRedis();
    return;
  }

  try {
    // -------------------------------------------------------------- (A1) pure window
    const withOld = assembleMaintenanceWindow({
      now: NOW,
      retentionDays: 30,
      oldestClickLogDay: DAY_FRESH,
    });
    const withNull = assembleMaintenanceWindow({
      now: NOW,
      retentionDays: 30,
      oldestClickLogDay: null,
    });
    record(
      withOld.fromDay === DAY_FRESH &&
        withOld.toDay === dayKeyOf(NOW) &&
        withOld.truncated === false &&
        withNull.fromDay === dayKeyOf(NOW) &&
        withNull.toDay === dayKeyOf(NOW),
      "(A1) assembleMaintenanceWindow pure: oldest day wins, null collapses to today, no truncation",
      `oldFrom=${withOld.fromDay} oldTo=${withOld.toDay} truncated=${withOld.truncated} nullFrom=${withNull.fromDay} nullTo=${withNull.toDay}`,
    );

    // -------------------------------------------------------------- (A2) DECISION-E
    // Seed + 3 clicks on DAY_FRESH ONLY. DAY_ROLLED has its DailyStat seed but no ClickLog
    // yet, so DAY_FRESH is genuinely the OLDEST ClickLog day at this measurement instant.
    const setup = await setupProbe();
    for (let i = 0; i < 3; i += 1) {
      await createClick({
        campaignId: setup.campaignId,
        linkId: setup.linkId,
        createdAt: new Date(dayKeyToUtcMs(DAY_FRESH) + (i + 1) * HOUR_MS),
        ipTag: `a6-fresh-${i}`,
      });
    }
    const previewBeforeRolledClicks = await previewMaintenance(NOW);
    record(
      previewBeforeRolledClicks.window.fromDay === DAY_FRESH &&
        previewBeforeRolledClicks.window.fromDay !== previewBeforeRolledClicks.window.cutoffDay,
      "(A2) DECISION-E on a never-rolled-up day: fromDay = oldest ClickLog day, NOT cutoffDay",
      `fromDay=${previewBeforeRolledClicks.window.fromDay} expectedFrom=${DAY_FRESH} cutoffDay=${previewBeforeRolledClicks.window.cutoffDay}`,
    );

    // -------------------------------------------------------------- (A3) preview writes nothing
    const before = {
      clicks: await prisma.clickLog.count(),
      visitors: await prisma.visitorSession.count(),
      daily: await prisma.dailyStat.count(),
      dbsize: await redis.dbsize(),
    };
    await previewMaintenance(NOW);
    const after = {
      clicks: await prisma.clickLog.count(),
      visitors: await prisma.visitorSession.count(),
      daily: await prisma.dailyStat.count(),
      dbsize: await redis.dbsize(),
    };
    record(
      before.clicks === after.clicks &&
        before.visitors === after.visitors &&
        before.daily === after.daily &&
        before.dbsize === after.dbsize,
      "(A3) preview writes nothing: ClickLog/VisitorSession/DailyStat/DBSIZE identical",
      `clicks=${before.clicks}/${after.clicks} visitors=${before.visitors}/${after.visitors} daily=${before.daily}/${after.daily} dbsize=${before.dbsize}/${after.dbsize}`,
    );

    // Staging for D60: NOW add the 2 DAY_ROLLED ClickLog rows (DAY_ROLLED = 2026-04-11 is
    // OLDER than DAY_FRESH, so it must not exist during (A2)). From here both old days carry
    // rows and the preview under test is the one (A4)/(A11)/(A12) consume.
    for (let i = 0; i < 2; i += 1) {
      await createClick({
        campaignId: setup.campaignId,
        linkId: setup.linkId,
        createdAt: new Date(dayKeyToUtcMs(DAY_ROLLED) + (i + 1) * HOUR_MS),
        ipTag: `a6-rolled-${i}`,
      });
    }

    const preview = await previewMaintenance(NOW);

    // -------------------------------------------------------------- (A4) honest counts
    const directFresh = await countClicksOnDay(DAY_FRESH);
    const directRolled = await countClicksOnDay(DAY_ROLLED);
    record(
      preview.retention.candidateClicks === directFresh + directRolled &&
        directFresh === 3 &&
        directRolled === 2,
      "(A4) honest counts: candidateClicks = direct ClickLog count over DAY_FRESH + DAY_ROLLED",
      `preview=${preview.retention.candidateClicks} fresh=${directFresh} rolled=${directRolled} sum=${directFresh + directRolled}`,
    );

    // -------------------------------------------------------------- (A11) THE D60 LOCK
    // A never-rolled-up overdue day MUST be a candidate, not a skip. This fails on the
    // pre-fix code because rolledUpDays was DailyStat-only. Do NOT weaken it.
    record(
      preview.retention.candidateDays.includes(DAY_FRESH) &&
        !preview.retention.skippedOldDays.includes(DAY_FRESH) &&
        preview.retention.deleteDays.includes(DAY_FRESH),
      "(A11) D60 lock: a never-rolled-up overdue day is a candidate, not a skip",
      `candidates=${preview.retention.candidateDays.join(",")} skipped=${preview.retention.skippedOldDays.join(",")} deleteDays=${preview.retention.deleteDays.join(",")}`,
    );

    // -------------------------------------------------------------- (A12) THE PARITY LOCK
    // Snapshot the preview's destructive plan, then apply ONCE with the same NOW and compare.
    const previewDeleteDays = [...preview.retention.deleteDays];
    const previewCandidateClicks = preview.retention.candidateClicks;
    const applied = await applyMaintenance(NOW);
    const unannouncedDeletes = applied.retentionDeletedClicks - previewCandidateClicks;
    record(
      sameSet(previewDeleteDays, applied.retentionDeletedDays) &&
        applied.retentionDeletedClicks === previewCandidateClicks &&
        unannouncedDeletes === 0,
      "(A12) parity lock: preview equals apply (deleteDays and candidateClicks)",
      `previewDeleteDays=${previewDeleteDays.join(",")} applyDeletedDays=${applied.retentionDeletedDays.join(",")} previewClicks=${previewCandidateClicks} applyClicks=${applied.retentionDeletedClicks} unannouncedDeletes=${unannouncedDeletes} orphanClicksReported=${preview.rollup.orphanClicks}`,
    );

    // -------------------------------------------------------------- (A5) ordering proof
    const freshLeft = await countClicksOnDay(DAY_FRESH);
    const rolledLeft = await countClicksOnDay(DAY_ROLLED);
    const freshDaily = await countDailyOnDay(DAY_FRESH);
    const rolledDaily = await countDailyOnDay(DAY_ROLLED);
    record(
      freshLeft === 0 && rolledLeft === 0 && freshDaily > 0 && rolledDaily > 0,
      "(A5) ordering proof: both days' ClickLog gone, DailyStat survived for each",
      `freshClicks=${freshLeft} rolledClicks=${rolledLeft} freshDaily=${freshDaily} rolledDaily=${rolledDaily}`,
    );

    // -------------------------------------------------------------- (A6) in-window day kept
    for (let i = 0; i < 2; i += 1) {
      await createClick({
        campaignId: setup.campaignId,
        linkId: setup.linkId,
        createdAt: new Date(dayKeyToUtcMs(DAY_RECENT) + (i + 1) * HOUR_MS),
        ipTag: `a6-recent-${i}`,
      });
    }
    const appliedRecent = await applyMaintenance(NOW);
    const recentLeft = await countClicksOnDay(DAY_RECENT);
    const recentDaily = await countDailyOnDay(DAY_RECENT);
    record(
      recentLeft === 2 &&
        recentDaily > 0 &&
        !appliedRecent.retentionDeletedDays.includes(DAY_RECENT),
      "(A6) in-window day survives: DAY_RECENT ClickLog=2, DailyStat>0, not deleted",
      `clicksLeft=${recentLeft} daily=${recentDaily} deletedDays=${appliedRecent.retentionDeletedDays.join(",")}`,
    );

    // -------------------------------------------------------------- (A7) idempotent
    const snapshotStats = async (): Promise<string> => {
      const rows = await prisma.dailyStat.findMany({
        orderBy: { id: "asc" },
        select: {
          id: true,
          validClicks: true,
          spamClicks: true,
          rateLimited: true,
          outOfWindow: true,
          uniqueVisitors: true,
        },
      });
      return JSON.stringify(rows);
    };
    const statsBeforeThird = await snapshotStats();
    await applyMaintenance(NOW);
    const statsAfterThird = await snapshotStats();
    record(
      statsBeforeThird === statsAfterThird,
      "(A7) idempotent: a third apply leaves every DailyStat row and counter unchanged",
      `rows=${JSON.parse(statsAfterThird).length} identical=${statsBeforeThird === statsAfterThird}`,
    );

    // -------------------------------------------------------------- (A8) syncSettingsCache
    await redis.del(settingsKey);
    const keyAbsentBefore = (await redis.get(settingsKey)) === null;
    const cfgverBefore = Number.parseInt((await redis.get(REDIS_KEY_VERSION_COUNTER)) ?? "0", 10);
    const sync = await syncSettingsCache();
    const keyAbsentAfter = (await redis.get(settingsKey)) === null;
    const cfgverAfter = Number.parseInt((await redis.get(REDIS_KEY_VERSION_COUNTER)) ?? "0", 10);
    record(
      keyAbsentBefore &&
        keyAbsentAfter &&
        cfgverAfter - cfgverBefore === SETTING_KEYS.length &&
        sync.keysInvalidated === SETTING_KEYS.length,
      "(A8) sync: settings:<key> re-absent, cfgver += SETTING_KEYS.length, keysInvalidated matches",
      `absentBefore=${keyAbsentBefore} absentAfter=${keyAbsentAfter} cfgver=${cfgverBefore}->${cfgverAfter} keys=${sync.keysInvalidated}/${SETTING_KEYS.length}`,
    );

    // -------------------------------------------------------------- (A9) sync touches nothing else
    const beforeSync = {
      reject: await scanCount(`${REDIS_KEY_PREFIX_REJECT_COUNTER}*`),
      ipMin: await scanCount(`${REDIS_KEY_PREFIX_RATE_IP_MIN}*`),
      ipDay: await scanCount(`${REDIS_KEY_PREFIX_RATE_IP_DAY}*`),
      clicks: await prisma.clickLog.count(),
      daily: await prisma.dailyStat.count(),
    };
    await syncSettingsCache();
    const afterSync = {
      reject: await scanCount(`${REDIS_KEY_PREFIX_REJECT_COUNTER}*`),
      ipMin: await scanCount(`${REDIS_KEY_PREFIX_RATE_IP_MIN}*`),
      ipDay: await scanCount(`${REDIS_KEY_PREFIX_RATE_IP_DAY}*`),
      clicks: await prisma.clickLog.count(),
      daily: await prisma.dailyStat.count(),
    };
    record(
      beforeSync.reject === afterSync.reject &&
        beforeSync.ipMin === afterSync.ipMin &&
        beforeSync.ipDay === afterSync.ipDay &&
        beforeSync.clicks === afterSync.clicks &&
        beforeSync.daily === afterSync.daily,
      "(A9) sync leaves rl:rej:*/rl:ip:* and ClickLog/DailyStat counts unchanged",
      `rej=${beforeSync.reject}/${afterSync.reject} ipMin=${beforeSync.ipMin}/${afterSync.ipMin} ipDay=${beforeSync.ipDay}/${afterSync.ipDay} clicks=${beforeSync.clicks}/${afterSync.clicks} daily=${beforeSync.daily}/${afterSync.daily}`,
    );

    // -------------------------------------------------------------- (A10) self-test + statics
    // The skippedOldDays signal the UI surfaces must actually fire, not always render empty.
    await createClick({
      campaignId: setup.campaignId,
      linkId: setup.linkId,
      createdAt: new Date(dayKeyToUtcMs(DAY_SELFTEST) + HOUR_MS),
      ipTag: "a6-self",
    });
    const selfPlan = planRetention({
      now: NOW,
      retentionDays: preview.window.retentionDays,
      rolledUpDays: [],
      observedDays: [DAY_SELFTEST],
    });
    const selfDetected =
      selfPlan.skippedOldDays.includes(DAY_SELFTEST) &&
      !selfPlan.candidateDays.includes(DAY_SELFTEST);
    await prisma.clickLog.deleteMany({
      where: {
        campaignId: setup.campaignId,
        createdAt: { gte: dayStart(DAY_SELFTEST), lt: dayEnd(DAY_SELFTEST) },
      },
    });
    const selfLeft = await countClicksOnDay(DAY_SELFTEST);

    const actionsSource = readSource("src/app/(admin)/admin/_actions/maintenance.ts");
    const panelSource = readSource("src/app/(admin)/admin/settings/MaintenancePanel.tsx");
    const libSource = readSource("src/lib/analytics/maintenance.ts");
    const actionGate = actionsSource.includes('assertAdmin("admin.write")');
    const actionNoEnv = !actionsSource.includes("process.env");
    const panelClient = panelSource.startsWith('"use client";');
    const panelNoDb = !panelSource.includes("getPrisma") && !panelSource.includes("getRedis");
    const libServerOnly = libSource.startsWith('import "server-only";');
    const unionGate = libSource.includes("rollupPlan.days") && libSource.includes("new Set(");
    const capGate = libSource.includes("MAX_DAYS_PER_RUN") && MAX_DAYS_PER_RUN === 400;

    record(
      selfDetected &&
        selfLeft === 0 &&
        actionGate &&
        actionNoEnv &&
        panelClient &&
        panelNoDb &&
        libServerOnly &&
        MAX_BACKFILL_DAYS === 400 &&
        unionGate &&
        capGate,
      "(A10) self-test + statics: skippedOldDays fires; server-only/auth/no-env/union/MAX_DAYS_PER_RUN hold",
      `selfDetected=${selfDetected} selfLeft=${selfLeft} actionGate=${actionGate} actionNoEnv=${actionNoEnv} panelClient=${panelClient} panelNoDb=${panelNoDb} libServerOnly=${libServerOnly} maxBackfill=${MAX_BACKFILL_DAYS} unionGate=${unionGate} maxDaysPerRun=${MAX_DAYS_PER_RUN}`,
    );
  } catch (error: unknown) {
    total += 1;
    failures += 1;
    console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  } finally {
    try {
      await cleanupProbe({ cfgverOriginal, settingsOriginal });
    } catch {
      // best effort; a cleanup failure shows up in the measured baseline line below.
    }

    const line = {
      clicks: await getPrisma().clickLog.count(),
      visitors: await getPrisma().visitorSession.count(),
      daily: await getPrisma().dailyStat.count(),
      campaigns: await getPrisma().campaign.count(),
      links: await getPrisma().affiliateLink.count(),
      rejectKeys: await scanCount(`${REDIS_KEY_PREFIX_REJECT_COUNTER}*`),
      cfgver: await getRedis().get(REDIS_KEY_VERSION_COUNTER),
    };
    console.log(
      `BASELINE ClickLog=${line.clicks} VisitorSession=${line.visitors} DailyStat=${line.daily} Campaign=${line.campaigns} AffiliateLink=${line.links} rl:rej=${line.rejectKeys} cfgver=${line.cfgver} (original=${cfgverOriginal})`,
    );

    await disconnectPrisma();
    await disconnectRedis();
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  }
}

main();
