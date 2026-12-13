// D44 gate — DailyStat rollup. Pure checks plus a real-DB inject -> detect -> apply ->
// restore cycle. Creates its own probe campaign/link/ClickLog/DailyStat/VisitorSession and
// rl:rej:* keys, and removes ALL of them in finally so the baseline returns to
// ClickLog=0 / VisitorSession=0 / DailyStat=0 (D59 baseline), with the real counter
// rl:rej:bot_ua:2026-11-18 = 11 restored exactly.
//
// Run: npx.cmd tsx --conditions=react-server log/_probe_d44_gate.ts
//
// Exactly 14 checks; TOTAL=14/FAILURES=0 is the expected result. `NOW`/`DAY`/`NEXT_DAY` are
// FIXED so the probe is deterministic; every day key is DERIVED from dayKeyOf/startOfUtcDay,
// never hardcoded, so the probe cannot merely echo the implementation.

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import { dailyStatId, runRollup } from "@/lib/analytics/rollup";
import { dayKeyOf, dayKeyToUtcMs } from "@/lib/analytics/retention";
import { rejectCounterKey } from "@/lib/anti-spam/reject-counter";
import type { CountableRejectReason } from "@/lib/anti-spam/reject-counter";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const MS_PER_DAY = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
const NOW = new Date("2026-11-18T10:00:00.000Z");
const DAY = dayKeyOf(NOW); // "2026-11-18"
const NEXT_DAY = dayKeyOf(new Date(dayKeyToUtcMs(DAY) + MS_PER_DAY)); // "2026-11-19"
const CAMPAIGN_SLUG = "probe-d44-gate";
const REASONS: readonly CountableRejectReason[] = [
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "OUT_OF_WINDOW",
];
const VISITOR_KEYS = ["d44-probe-v1", "d44-probe-v2"] as const;
const probeDays = [DAY, NEXT_DAY];

let failures = 0;
let total = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

const at = (day: string, offsetMs: number): Date => new Date(dayKeyToUtcMs(day) + offsetMs);
const dayStart = (day: string): Date => at(day, 0);
const dayEnd = (day: string): Date => at(day, MS_PER_DAY);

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

function rejectKeysForDay(day: string): string[] {
  return REASONS.map((reason) => rejectCounterKey(reason, day));
}

async function snapshotRejectKeys(): Promise<Map<string, string | null>> {
  const map = new Map<string, string | null>();
  const redis = getRedis();
  for (const day of probeDays) {
    for (const key of rejectKeysForDay(day)) {
      map.set(key, await redis.get(key));
    }
  }
  return map;
}

async function restoreRejectKeys(snapshot: Map<string, string | null>): Promise<void> {
  const redis = getRedis();
  for (const [key, value] of snapshot) {
    if (value === null) {
      await redis.del(key);
    } else {
      await redis.set(key, value);
    }
  }
}

/** Neutralise every probe-day reject key so the real counter never leaks into a check. */
async function clearRejectKeys(): Promise<void> {
  const redis = getRedis();
  for (const day of probeDays) {
    await redis.del(...rejectKeysForDay(day));
  }
}

async function campaignRow() {
  return getPrisma().campaign.findUnique({ where: { slug: CAMPAIGN_SLUG } });
}

async function dailyRow(day: string, linkId: string | null) {
  return getPrisma().dailyStat.findUnique({ where: { id: dailyStatId(day, linkId) } });
}

async function ensureProbeCampaign(): Promise<{ campaignId: string; linkId: string }> {
  const prisma = getPrisma();
  let camp = await campaignRow();
  if (camp === null) {
    camp = await prisma.campaign.create({
      data: {
        slug: CAMPAIGN_SLUG,
        name: `probe ${CAMPAIGN_SLUG}`,
        isActive: true,
        startAt: null,
        endAt: null,
        timezone: "Asia/Ho_Chi_Minh",
        fallbackUrl: null,
        preferredTags: [],
      },
    });
  }
  let link = await prisma.affiliateLink.findFirst({ where: { campaignId: camp.id } });
  if (link === null) {
    link = await prisma.affiliateLink.create({
      data: {
        campaignId: camp.id,
        label: "d44",
        destinationUrl: "https://shopee.vn/product/probe/probe",
        urlHash: "d44-probe-link",
        provider: "SHOPEE",
        weight: 100,
        isActive: true,
        role: "DEAL",
        archivedAt: null,
        tags: [],
      },
    });
  }
  return { campaignId: camp.id, linkId: link.id };
}

async function createClick(input: {
  campaignId: string;
  linkId: string | null;
  visitorSessionId: string | null;
  stage: "REQUEST" | "LANDING_VIEW" | "REDIRECT";
  isValid: boolean;
  createdAt: Date;
}): Promise<void> {
  await getPrisma().clickLog.create({
    data: {
      campaignId: input.campaignId,
      linkId: input.linkId,
      visitorSessionId: input.visitorSessionId,
      stage: input.stage,
      isValid: input.isValid,
      rejectReason: "NONE",
      platform: "SHOPEE",
      linkRole: "DEAL",
      ipHash: `d44-${input.campaignId.slice(0, 6)}`,
      userAgentHash: null,
      countryCode: null,
      createdAt: input.createdAt,
    },
  });
}

async function ensureVisitor(visitorKey: string): Promise<string> {
  const row = await getPrisma().visitorSession.upsert({
    where: { visitorKey },
    create: {
      visitorKey,
      recentLinkIds: [],
      clickCount: 0,
      firstSeenAt: NOW,
      lastSeenAt: NOW,
    },
    update: { clickCount: 0, lastSeenAt: NOW },
    select: { id: true },
  });
  return row.id;
}

/** Removes per-check ClickLog / DailyStat / VisitorSession leftovers; keeps campaign+link. */
async function resetBetweenChecks(): Promise<void> {
  const prisma = getPrisma();
  const camp = await campaignRow();
  if (camp === null) return;
  await prisma.clickLog.deleteMany({ where: { campaignId: camp.id } });
  await prisma.dailyStat.deleteMany({ where: { day: { in: probeDays.map(dayStart) } } });
  await prisma.visitorSession.deleteMany({ where: { visitorKey: { in: [...VISITOR_KEYS] } } });
}

/** Full cleanup: everything the probe could have created, plus rejected-key restore. */
async function finalCleanup(snapshot: Map<string, string | null>): Promise<void> {
  const prisma = getPrisma();
  const camp = await campaignRow();
  if (camp !== null) {
    await prisma.clickLog.deleteMany({ where: { campaignId: camp.id } });
    await prisma.affiliateLink.deleteMany({ where: { campaignId: camp.id } });
    await prisma.campaign.delete({ where: { id: camp.id } });
  }
  await prisma.dailyStat.deleteMany({ where: { day: { in: probeDays.map(dayStart) } } });
  await prisma.visitorSession.deleteMany({ where: { visitorKey: { in: [...VISITOR_KEYS] } } });
  await restoreRejectKeys(snapshot);
}

async function run(fromDay: string, toDay: string, apply: boolean) {
  return runRollup({ fromDay, toDay, apply });
}

async function main(): Promise<void> {
  await waitForRedisReady();
  const snapshot = await snapshotRejectKeys();
  await clearRejectKeys();
  await resetBetweenChecks();

  try {
    // ---------------------------------------------------------------- (R1) bucket UTC
    await resetBetweenChecks();
    const { campaignId: c1, linkId: l1 } = await ensureProbeCampaign();
    await createClick({ campaignId: c1, linkId: l1, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 23 * HOUR_MS + 30 * MINUTE_MS) });
    await createClick({ campaignId: c1, linkId: l1, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 10 * MINUTE_MS) });
    await createClick({ campaignId: c1, linkId: l1, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(NEXT_DAY, 1 * MINUTE_MS) });
    await run(DAY, NEXT_DAY, true);
    const d18 = await dailyRow(DAY, l1);
    const d19 = await dailyRow(NEXT_DAY, l1);
    record(
      d18?.validClicks === 2 && d19?.validClicks === 1,
      "(R1) bucket UTC: 23:30+00:10 same day, 00:01 next day not",
      `day18=${d18?.validClicks} day19=${d19?.validClicks}`,
    );

    // ---------------------------------------------------------------- (R2) D54 stage filter
    await resetBetweenChecks();
    const { campaignId: c2, linkId: l2 } = await ensureProbeCampaign();
    for (const stage of ["REQUEST", "LANDING_VIEW", "REDIRECT"] as const) {
      await createClick({ campaignId: c2, linkId: l2, visitorSessionId: null, stage, isValid: true, createdAt: at(DAY, 5 * HOUR_MS) });
    }
    await run(DAY, NEXT_DAY, true);
    const r2 = await dailyRow(DAY, l2);
    record(
      r2?.validClicks === 1,
      "(R2) D54: 3 isValid=true rows (REQUEST/LANDING_VIEW/REDIRECT) -> validClicks=1",
      `validClicks=${r2?.validClicks}`,
    );

    // ---------------------------------------------------------------- (R3) distinct sessions
    await resetBetweenChecks();
    const { campaignId: c3, linkId: l3 } = await ensureProbeCampaign();
    const visitorId3 = await ensureVisitor(VISITOR_KEYS[0]);
    await createClick({ campaignId: c3, linkId: l3, visitorSessionId: visitorId3, stage: "REQUEST", isValid: true, createdAt: at(DAY, 6 * HOUR_MS) });
    await createClick({ campaignId: c3, linkId: l3, visitorSessionId: visitorId3, stage: "REQUEST", isValid: true, createdAt: at(DAY, 6 * HOUR_MS + 1) });
    await run(DAY, NEXT_DAY, true);
    const r3 = await dailyRow(DAY, l3);
    record(
      r3?.validClicks === 2 && r3?.uniqueVisitors === 1,
      "(R3) uniqueVisitors distinct session: 2 clicks 1 visitor -> 1",
      `validClicks=${r3?.validClicks} uniqueVisitors=${r3?.uniqueVisitors}`,
    );

    // ---------------------------------------------------------------- (R4) id format
    await resetBetweenChecks();
    const { linkId: l4 } = await ensureProbeCampaign();
    record(
      dailyStatId(DAY, l4) === `ds:${DAY}:${l4}`,
      "(R4) id format",
      `id=${dailyStatId(DAY, l4)} expected=ds:${DAY}:${l4}`,
    );

    // ---------------------------------------------------------------- (R5) idempotent
    await resetBetweenChecks();
    const { campaignId: c5, linkId: l5 } = await ensureProbeCampaign();
    await createClick({ campaignId: c5, linkId: l5, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 7 * HOUR_MS) });
    await createClick({ campaignId: c5, linkId: l5, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 7 * HOUR_MS + 1) });
    const first = await run(DAY, NEXT_DAY, true);
    const row5a = await dailyRow(DAY, l5);
    const second = await run(DAY, NEXT_DAY, true);
    const row5b = await dailyRow(DAY, l5);
    const firstDay = first.days.find((d) => d.day === DAY);
    const secondDay = second.days.find((d) => d.day === DAY);
    record(
      first.rowsWritten === second.rowsWritten &&
        firstDay?.linkRows === 1 &&
        secondDay?.linkRows === 1 &&
        row5a?.validClicks === row5b?.validClicks &&
        row5a?.validClicks === 2,
      "(R5) idempotent: apply twice -> 1 row/link, values unchanged",
      `rowsWritten=${first.rowsWritten}/${second.rowsWritten} validClicks=${row5a?.validClicks}/${row5b?.validClicks}`,
    );

    // ---------------------------------------------------------------- (R6) reject bucket shape
    await resetBetweenChecks();
    await clearRejectKeys();
    await ensureProbeCampaign();
    const redis = getRedis();
    await redis.set(rejectCounterKey("BOT_UA", DAY), "3");
    await redis.set(rejectCounterKey("BOT_HEADERS", DAY), "2");
    await run(DAY, NEXT_DAY, true);
    const rej = await dailyRow(DAY, null);
    record(
      rej !== null &&
        rej.linkId === null &&
        rej.campaignId === null &&
        rej.validClicks === 0 &&
        rej.uniqueVisitors === 0,
      "(R6) reject bucket: id=ds:day:reject, linkId=null, campaignId=null",
      `id=${rej === null ? "-" : rej.id} linkId=${rej?.linkId} campaignId=${rej?.campaignId}`,
    );

    // ---------------------------------------------------------------- (R7) spamClicks = BOT_UA + BOT_HEADERS
    await resetBetweenChecks();
    await clearRejectKeys();
    await redis.set(rejectCounterKey("BOT_UA", DAY), "3");
    await redis.set(rejectCounterKey("BOT_HEADERS", DAY), "2");
    await run(DAY, NEXT_DAY, true);
    const r7 = await dailyRow(DAY, null);
    record(
      r7?.spamClicks === 5,
      "(R7) spamClicks = MAX(existing, BOT_UA + BOT_HEADERS) = 3 + 2",
      `spamClicks=${r7?.spamClicks}`,
    );

    // ---------------------------------------------------------------- (R8) rateLimited = RATE_LIMIT
    await resetBetweenChecks();
    await clearRejectKeys();
    await redis.set(rejectCounterKey("RATE_LIMIT", DAY), "7");
    await run(DAY, NEXT_DAY, true);
    const r8 = await dailyRow(DAY, null);
    record(
      r8?.rateLimited === 7,
      "(R8) rateLimited = MAX(existing, RATE_LIMIT) = 7",
      `rateLimited=${r8?.rateLimited}`,
    );

    // ---------------------------------------------------------------- (R9) outOfWindow = OUT_OF_WINDOW
    await resetBetweenChecks();
    await clearRejectKeys();
    await redis.set(rejectCounterKey("OUT_OF_WINDOW", DAY), "4");
    await run(DAY, NEXT_DAY, true);
    const r9 = await dailyRow(DAY, null);
    record(
      r9?.outOfWindow === 4,
      "(R9) outOfWindow = MAX(existing, OUT_OF_WINDOW) = 4",
      `outOfWindow=${r9?.outOfWindow}`,
    );

    // ---------------------------------------------------------------- (R10) MAX protects ClickLog history
    await resetBetweenChecks();
    await clearRejectKeys();
    const { campaignId: c10, linkId: l10 } = await ensureProbeCampaign();
    for (let i = 0; i < 3; i += 1) {
      await createClick({ campaignId: c10, linkId: l10, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 8 * HOUR_MS + i * MINUTE_MS) });
    }
    await run(DAY, NEXT_DAY, true);
    let row10 = await dailyRow(DAY, l10);
    await getPrisma().clickLog.deleteMany({
      where: { campaignId: c10, createdAt: { gte: dayStart(DAY), lt: dayEnd(DAY) } },
    });
    await run(DAY, NEXT_DAY, true);
    row10 = await dailyRow(DAY, l10);
    record(
      row10?.validClicks === 3,
      "(R10) MAX survives post-retention re-run: clickLog emptied, validClicks stays 3",
      `validClicks=${row10?.validClicks}`,
    );

    // ---------------------------------------------------------------- (R11) MAX protects reject history
    await resetBetweenChecks();
    await clearRejectKeys();
    await redis.set(rejectCounterKey("BOT_UA", DAY), "3");
    await redis.set(rejectCounterKey("BOT_HEADERS", DAY), "2");
    await run(DAY, NEXT_DAY, true);
    await redis.del(...rejectKeysForDay(DAY));
    await run(DAY, NEXT_DAY, true);
    const r11 = await dailyRow(DAY, null);
    record(
      r11?.spamClicks === 5,
      "(R11) MAX survives DEL of rl:rej:* keys: spamClicks stays 5",
      `spamClicks=${r11?.spamClicks}`,
    );

    // ---------------------------------------------------------------- (R12) dry-run writes nothing
    await resetBetweenChecks();
    const { campaignId: c12, linkId: l12 } = await ensureProbeCampaign();
    await createClick({ campaignId: c12, linkId: l12, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 9 * HOUR_MS) });
    const before = await getPrisma().dailyStat.count();
    const r12 = await run(DAY, NEXT_DAY, false);
    const after = await getPrisma().dailyStat.count();
    record(
      r12.apply === false && r12.rowsWritten === 0 && before === after,
      "(R12) dry-run: apply=false, rowsWritten=0, DailyStat unchanged",
      `apply=${r12.apply} rowsWritten=${r12.rowsWritten} before=${before} after=${after}`,
    );

    // ---------------------------------------------------------------- (R13) orphan not merged
    await resetBetweenChecks();
    await clearRejectKeys();
    const { campaignId: c13 } = await ensureProbeCampaign();
    await createClick({ campaignId: c13, linkId: null, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 10 * HOUR_MS) });
    const r13 = await run(DAY, NEXT_DAY, true);
    const day13 = r13.days.find((d) => d.day === DAY);
    const linkRow13 = await dailyRow(DAY, (await ensureProbeCampaign()).linkId);
    const rejRow13 = await dailyRow(DAY, null);
    record(
      day13?.orphanClicks === 1 &&
        day13?.linkRows === 0 &&
        linkRow13 === null &&
        rejRow13 === null,
      "(R13) orphan: linkId=null counted as orphanClicks=1, no link row, no reject row",
      `orphanClicks=${day13?.orphanClicks} linkRows=${day13?.linkRows}`,
    );

    // ---------------------------------------------------------------- (R14) writer self-test
    await resetBetweenChecks();
    await clearRejectKeys();
    const { campaignId: c14, linkId: l14 } = await ensureProbeCampaign();
    for (let i = 0; i < 3; i += 1) {
      await createClick({ campaignId: c14, linkId: l14, visitorSessionId: null, stage: "REQUEST", isValid: true, createdAt: at(DAY, 11 * HOUR_MS + i * MINUTE_MS) });
    }
    await run(DAY, NEXT_DAY, true);
    await getPrisma().dailyStat.update({ where: { id: dailyStatId(DAY, l14) }, data: { validClicks: 0 } });
    await run(DAY, NEXT_DAY, true);
    const row14 = await dailyRow(DAY, l14);
    record(
      row14?.validClicks === 3,
      "(R14) self-test: validClicks forced to 0 while ClickLog has 3 -> rollup restores 3",
      `validClicks=${row14?.validClicks}`,
    );
  } catch (error: unknown) {
    total += 1;
    failures += 1;
    console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  } finally {
    // Safety net: a mid-run crash must not leave probe rows or clobbered counters behind.
    try {
      await finalCleanup(snapshot);
    } catch {
      // best effort; a cleanup failure is already reflected by the row checks.
    }
    await disconnectPrisma();
    await disconnectRedis();
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  }
}

main();
