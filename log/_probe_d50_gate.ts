// D50 gate — ClickLog retention. Pure-function edge cases (P1-P5) plus a real-DB
// inject -> detect -> apply -> restore cycle (P6-P10). It creates its own probe campaign,
// link, DailyStat rows, ClickLog rows and rl:rej:* keys, and removes ALL of them in finally
// so the baseline returns to ClickLog=0 / VisitorSession=0 / DailyStat=0 (D59 baseline).
//
// Run: npx.cmd tsx --conditions=react-server log/_probe_d50_gate.ts
//
// Exactly 10 checks; TOTAL=10/FAILURES=0 is the expected result. `now` and retentionDays are
// fixed so the probe is deterministic; every day key is DERIVED from computeCutoff, never
// hardcoded, so the probe cannot merely echo the implementation.
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import {
  computeCutoff,
  dayKeyOf,
  dayKeyToUtcMs,
  planRetention,
  runRetention,
  startOfUtcDay,
} from "@/lib/analytics/retention";
import { rejectCounterKey } from "@/lib/anti-spam/reject-counter";
import type { CountableRejectReason } from "@/lib/anti-spam/reject-counter";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const MS_PER_DAY = 86_400_000;
const NOW = new Date("2026-11-18T10:00:00.000Z");
const RETENTION_DAYS = 90;
const SLUG = "probe-d50-gate";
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

// Derived day keys (never hardcoded expectations).
const cutoff = computeCutoff(NOW, RETENTION_DAYS);
const KEPT_DAY = cutoff.cutoffDay; // exactly retentionDays ago -> NOT eligible (kept)
const CANDIDATE_DAY = dayKeyOf(new Date(cutoff.cutoffMs - MS_PER_DAY)); // 1 day older -> eligible
const SKIPPED_DAY = dayKeyOf(new Date(cutoff.cutoffMs - 2 * MS_PER_DAY)); // older, never rolled up
const SELF_DAY = dayKeyOf(new Date(cutoff.cutoffMs - 10 * MS_PER_DAY)); // fresh self-test day

function dayStart(day: string): Date {
  return new Date(dayKeyToUtcMs(day));
}

function dayEnd(day: string): Date {
  return new Date(dayKeyToUtcMs(day) + MS_PER_DAY);
}

function eligible(day: string): boolean {
  return dayKeyToUtcMs(day) < cutoff.cutoffMs;
}

async function countClicksOnDay(day: string): Promise<number> {
  return getPrisma().clickLog.count({
    where: { createdAt: { gte: dayStart(day), lt: dayEnd(day) } },
  });
}

function rejectKeysFor(day: string): string[] {
  return REASONS.map((reason) => rejectCounterKey(reason, day));
}

async function redisHas(key: string): Promise<boolean> {
  return (await getRedis().get(key)) !== null;
}

/**
 * ioredis here runs with enableOfflineQueue=false: the first command before "ready" is
 * REJECTED, not queued. Wait for the connection before the probe touches Redis.
 */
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

async function countRejectKeysFor(day: string): Promise<number> {
  const keys = rejectKeysFor(day);
  let present = 0;
  for (const key of keys) {
    if (await redisHas(key)) present += 1;
  }
  return present;
}

async function seedRejectKeys(day: string): Promise<void> {
  for (const key of rejectKeysFor(day)) {
    await getRedis().set(key, "1");
  }
}

async function clearRejectKeys(day: string): Promise<void> {
  await getRedis().del(...rejectKeysFor(day));
}

const probeDays = [CANDIDATE_DAY, KEPT_DAY, SELF_DAY, SKIPPED_DAY];

/**
 * Removes every row/key this probe could have created. Idempotent; safe to call on a clean
 * DB. Runs both before setup (clears stale leftovers from a crashed run) and in finally.
 */
async function cleanupProbe(): Promise<void> {
  const prisma = getPrisma();
  const existing = await prisma.campaign.findUnique({ where: { slug: SLUG } });
  if (existing !== null) {
    await prisma.clickLog.deleteMany({ where: { campaignId: existing.id } });
    await prisma.affiliateLink.deleteMany({ where: { campaignId: existing.id } });
    await prisma.campaign.deleteMany({ where: { id: existing.id } });
  }
  // DailyStat is date-keyed; delete only the probe's own days.
  await prisma.dailyStat.deleteMany({
    where: { day: { in: probeDays.map((day) => dayStart(day)) } },
  });
  for (const day of probeDays) {
    await clearRejectKeys(day);
  }
}

async function mainSetup(): Promise<{ campaignId: string; linkId: string }> {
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
      label: "D50",
      destinationUrl: "https://shopee.vn/product/5000/5000",
      urlHash: "d50-gate-link",
      provider: "SHOPEE",
      weight: 100,
      isActive: true,
      role: "DEAL",
      archivedAt: null,
      tags: [],
    },
  });

  // DailyStat for the candidate and the kept day (the "has been rolled up" evidence).
  await prisma.dailyStat.create({
    data: { id: `ds:${CANDIDATE_DAY}:probe`, day: dayStart(CANDIDATE_DAY), validClicks: 1 },
  });
  await prisma.dailyStat.create({
    data: { id: `ds:${KEPT_DAY}:probe`, day: dayStart(KEPT_DAY), validClicks: 1 },
  });

  // One click on each day, both owned by the probe campaign so cleanup can find them.
  for (const day of [CANDIDATE_DAY, KEPT_DAY]) {
    await prisma.clickLog.create({
      data: {
        campaignId: campaign.id,
        linkId: link.id,
        visitorSessionId: null,
        stage: "REQUEST",
        isValid: true,
        rejectReason: "NONE",
        platform: "SHOPEE",
        linkRole: "DEAL",
        ipHash: `d50-${day}`,
        userAgentHash: null,
        countryCode: null,
        createdAt: new Date(dayKeyToUtcMs(day) + 3_600_000),
      },
    });
  }

  await seedRejectKeys(CANDIDATE_DAY);
  await seedRejectKeys(KEPT_DAY);

  return { campaignId: campaign.id, linkId: link.id };
}

async function main(): Promise<void> {
  await waitForRedisReady();
  await cleanupProbe();
  await mainSetup();

  // ---------------------------------------------------------------- pure checks
  // (P1) startOfUtcDay zeroes the time component.
  const p1 = startOfUtcDay(new Date("2026-11-18T23:59:59.999Z")).toISOString();
  record(
    p1 === "2026-11-18T00:00:00.000Z",
    "(P1) startOfUtcDay zeroes time",
    `${p1}`,
  );

  // (P2) cutoff is a whole-day boundary exactly retentionDays before today's UTC midnight;
  // the boundary day itself is KEPT and one day earlier is eligible (retention is a LOWER
  // bound). Day keys are derived from computeCutoff, not hardcoded.
  const p2BoundaryNotEligible = eligible(KEPT_DAY) === false;
  const p2EarlierEligible = eligible(CANDIDATE_DAY) === true;
  const p2DeltaCorrect =
    startOfUtcDay(NOW).getTime() - cutoff.cutoffMs === RETENTION_DAYS * MS_PER_DAY;
  record(
    p2BoundaryNotEligible && p2EarlierEligible && p2DeltaCorrect,
    "(P2) cutoff=lower bound; boundary kept, earlier eligible",
    `cutoff=${new Date(cutoff.cutoffMs).toISOString()} boundaryEligible=${eligible(KEPT_DAY)} earlierEligible=${eligible(CANDIDATE_DAY)}`,
  );

  // (P3) old day that was never rolled up -> skippedOldDays, never a candidate.
  const p3 = planRetention({
    now: NOW,
    retentionDays: RETENTION_DAYS,
    rolledUpDays: [CANDIDATE_DAY, KEPT_DAY],
    observedDays: [SKIPPED_DAY, CANDIDATE_DAY, KEPT_DAY],
  });
  record(
    p3.skippedOldDays.includes(SKIPPED_DAY) && !p3.candidateDays.includes(SKIPPED_DAY),
    "(P3) old-but-not-rolled-up -> skippedOldDays, not candidate",
    `skipped=${p3.skippedOldDays.join(",")} candidates=${p3.candidateDays.join(",")}`,
  );

  // (P4) rolled up and overdue -> candidate.
  record(
    p3.candidateDays.includes(CANDIDATE_DAY),
    "(P4) rolled-up + overdue -> candidateDays",
    `candidates=${p3.candidateDays.join(",")}`,
  );

  // (P5) rolled up but within retention -> keptDays, never deleted.
  record(
    p3.keptDays.includes(KEPT_DAY) && !p3.candidateDays.includes(KEPT_DAY),
    "(P5) rolled-up + in-window -> keptDays only",
    `kept=${p3.keptDays.join(",")}`,
  );

  // ---------------------------------------------------------------- DB checks
  // (P6) dry-run deletes nothing; DB count is unchanged.
  const clicksBefore = await getPrisma().clickLog.count();
  const dry = await runRetention({ now: NOW, retentionDays: RETENTION_DAYS, apply: false });
  const clicksAfterDry = await getPrisma().clickLog.count();
  record(
    dry.deletedClicks === 0 &&
      dry.deletedRejectKeys === 0 &&
      dry.deletedDays.length === 0 &&
      clicksAfterDry === clicksBefore,
    "(P6) dry-run deletes nothing, DB unchanged",
    `deleted=${dry.deletedClicks}/${dry.deletedRejectKeys} before=${clicksBefore} after=${clicksAfterDry}`,
  );

  // (P7) apply deletes the candidate day's ClickLog and keeps the in-window day's.
  const applied = await runRetention({ now: NOW, retentionDays: RETENTION_DAYS, apply: true });
  const candidateRemaining = await countClicksOnDay(CANDIDATE_DAY);
  const keptRemaining = await countClicksOnDay(KEPT_DAY);
  record(
    applied.deletedClicks >= 1 && candidateRemaining === 0 && keptRemaining === 1,
    "(P7) apply deletes candidate ClickLog, keeps in-window ClickLog",
    `deleted=${applied.deletedClicks} candidateLeft=${candidateRemaining} keptLeft=${keptRemaining}`,
  );

  // (P8) apply deletes the four candidate-day reject keys and keeps the in-window keys.
  const candidateKeysLeft = await countRejectKeysFor(CANDIDATE_DAY);
  const keptKeysLeft = await countRejectKeysFor(KEPT_DAY);
  record(
    candidateKeysLeft === 0 && keptKeysLeft === 4,
    "(P8) apply DELs candidate rl:rej:* keys, keeps in-window keys",
    `candidateKeys=${candidateKeysLeft} keptKeys=${keptKeysLeft}`,
  );

  // (P9) idempotent: a second apply over the same now deletes nothing.
  const second = await runRetention({ now: NOW, retentionDays: RETENTION_DAYS, apply: true });
  record(
    second.deletedClicks === 0 && second.deletedRejectKeys === 0,
    "(P9) idempotent second apply -> 0 clicks, 0 keys",
    `deleted=${second.deletedClicks}/${second.deletedRejectKeys}`,
  );

  // (P10) SELF-TEST: inject a rolled-up candidate day + one click + four keys; confirm the
  // plan detects it; apply; confirm the click/keys are gone; then global-clean and confirm
  // ClickLog / DailyStat / Redis are back to the 0 / 0 / 0 baseline.
  const prisma = getPrisma();
  await prisma.dailyStat.create({
    data: { id: `ds:${SELF_DAY}:probe`, day: dayStart(SELF_DAY), validClicks: 1 },
  });
  const existingCampaign = await prisma.campaign.findUniqueOrThrow({ where: { slug: SLUG } });
  const existingLink = await prisma.affiliateLink.findFirstOrThrow({
    where: { campaignId: existingCampaign.id },
  });
  await prisma.clickLog.create({
    data: {
      campaignId: existingCampaign.id,
      linkId: existingLink.id,
      visitorSessionId: null,
      stage: "REQUEST",
      isValid: true,
      rejectReason: "NONE",
      platform: "SHOPEE",
      linkRole: "DEAL",
      ipHash: `d50-${SELF_DAY}`,
      userAgentHash: null,
      countryCode: null,
      createdAt: new Date(dayKeyToUtcMs(SELF_DAY) + 3_600_000),
    },
  });
  await seedRejectKeys(SELF_DAY);

  const rolledUpRows = await prisma.dailyStat.findMany({ distinct: ["day"], select: { day: true } });
  const detectPlan = planRetention({
    now: NOW,
    retentionDays: RETENTION_DAYS,
    rolledUpDays: rolledUpRows.map((row) => dayKeyOf(row.day)),
  });
  const detected = detectPlan.candidateDays.includes(SELF_DAY);

  const selfApply = await runRetention({ now: NOW, retentionDays: RETENTION_DAYS, apply: true });
  const selfClicksLeft = await countClicksOnDay(SELF_DAY);
  const selfKeysLeft = await countRejectKeysFor(SELF_DAY);

  // Global clean: every probe row/key.
  await cleanupProbe();

  const totalClicks = await prisma.clickLog.count();
  const totalVisitors = await prisma.visitorSession.count();
  const totalDaily = await prisma.dailyStat.count();
  const anyKeyLeft = (
    await Promise.all([CANDIDATE_DAY, KEPT_DAY, SELF_DAY].map((day) => countRejectKeysFor(day)))
  ).some((n) => n !== 0);

  record(
    detected &&
      selfApply.deletedClicks >= 1 &&
      selfApply.deletedRejectKeys === 4 &&
      selfClicksLeft === 0 &&
      selfKeysLeft === 0 &&
      totalClicks === 0 &&
      totalVisitors === 0 &&
      totalDaily === 0 &&
      anyKeyLeft === false,
    "(P10) self-test inject->detect->apply->restore to 0/0/0 baseline",
    `detected=${detected} deleted=${selfApply.deletedClicks}/${selfApply.deletedRejectKeys} clicks=${totalClicks} visitors=${totalVisitors} daily=${totalDaily} keysLeft=${anyKeyLeft}`,
  );
}

main()
  .catch((error: unknown) => {
    total += 1;
    failures += 1;
    console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  })
  .finally(async () => {
    // Safety net: a mid-run crash must not leave probe rows behind.
    try {
      await cleanupProbe();
    } catch {
      // best effort; a cleanup failure is already reflected by the row checks.
    }
    await disconnectPrisma();
    await disconnectRedis();
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  });
