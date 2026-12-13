import "server-only";

import {
  readRejectCountsForDay,
  type CountableRejectReason,
} from "@/lib/anti-spam/reject-counter";
import { REDIS_KEY_PREFIX_REJECT_COUNTER } from "@/lib/config/constants";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";

import { dayKeyOf, dayKeyToUtcMs, startOfUtcDay, waitForRedisReady } from "./retention";

/**
 * DailyStat rollup (D44) — the job that condenses ClickLog rows (and the rl:rej:* reject
 * counters) into ONE DailyStat row per (UTC day, link) plus ONE per-day reject bucket.
 *
 * Load-bearing decisions (chosen by the PM, NOT to be "improved" here):
 *
 * 1. UTC BUCKETS. day = UTC date of ClickLog.createdAt via dayKeyOf/startOfUtcDay. The
 *    reject counters are keyed by the same UTC day (utcDayKey), so a click recorded at
 *    23:30Z and one at 00:10Z of the same UTC day land in the same bucket, and a click at
 *    00:01Z of the next UTC day does not. No local time, no campaign timezone.
 *
 * 2. STAGE FILTER, NOT JUST isValid (D54). Token render mode writes THREE isValid=true rows
 *    for ONE click (REQUEST, LANDING_VIEW, REDIRECT). Counting isValid alone would triple
 *    validClicks the instant token mode is flipped on. validClicks and uniqueVisitors count
 *    ONLY stage='REQUEST' AND isValid=true.
 *
 * 3. ABSOLUTE MAX FOR EVERY COLUMN (D55/D56). newValue(col) = MAX(existingCol, recomputedCol)
 *    for all five columns — not only the three reject columns. MAX is not about dedup; it is
 *    about surviving a post-retention re-run when the source ClickLog rows no longer exist.
 *    D50 deletes a rolled-up day's ClickLog. Re-running the rollup for that day would read an
 *    EMPTY ClickLog and recompute validClicks=0; a plain overwrite would wipe real history.
 *    MAX(existing, 0) keeps the real number, so the rollup is idempotent AND never enriches
 *    away the past.
 *
 * 4. REJECT BUCKET = linkId null / campaignId null. The reject counters are GLOBAL per UTC
 *    day (one INCR per rejected request, no link), so they live in a single per-day bucket
 *    with id="ds:<day>:reject". The three reject columns on every LINK row are always 0 —
 *    writing a global count into each link row would multiply the same number by the number
 *    of links. Only the reject bucket carries spamClicks/rateLimited/outOfWindow.
 *
 * 5. ORPHAN CLICKS (linkId null) are NOT folded into the reject bucket. A ClickLog row whose
 *    link was deleted (FK ON DELETE SET NULL) is not a rejected request; it is counted as
 *    orphanClicks and only logged, never written to DailyStat.
 *
 * Idempotency comes from the DETERMINISTIC primary key (D51):
 *   id = "ds:<YYYY-MM-DD>:<linkId>" for a link row, "ds:<YYYY-MM-DD>:reject" for the bucket.
 * The (day, linkId) UNIQUE index does NOT make this idempotent: linkId IS NULL is allowed to
 * repeat, so many rows could share (day, null). The PK is what guarantees one row per bucket.
 */

const MS_PER_DAY = 86_400_000;

/** The five non-key DailyStat counters this rollup owns. */
export type DailyStatCounts = {
  validClicks: number;
  spamClicks: number;
  rateLimited: number;
  outOfWindow: number;
  uniqueVisitors: number;
};

/**
 * Deterministic primary key for a DailyStat row (D51). "ds:" is written HERE and nowhere
 * else; every caller goes through this so the format cannot drift. linkId null = reject
 * bucket, any other value = that link's row for the day.
 */
export function dailyStatId(day: string, linkId: string | null): string {
  return linkId === null ? `ds:${day}:reject` : `ds:${day}:${linkId}`;
}

/**
 * Absolute MAX merge, column by column. See decision 3: on a re-run after D50 deleted the
 * day's ClickLog, recomputed values are 0 while existing holds the real number; MAX keeps it.
 */
export function mergeMax(
  existing: DailyStatCounts | null,
  recomputed: DailyStatCounts,
): DailyStatCounts {
  return {
    validClicks: Math.max(existing?.validClicks ?? 0, recomputed.validClicks),
    spamClicks: Math.max(existing?.spamClicks ?? 0, recomputed.spamClicks),
    rateLimited: Math.max(existing?.rateLimited ?? 0, recomputed.rateLimited),
    outOfWindow: Math.max(existing?.outOfWindow ?? 0, recomputed.outOfWindow),
    uniqueVisitors: Math.max(existing?.uniqueVisitors ?? 0, recomputed.uniqueVisitors),
  };
}

/**
 * Maps the four counted reject reasons to the three DailyStat reject columns. BOT_UA and
 * BOT_HEADERS are both "spam"; the other two are 1:1. Pure, so it is unit-testable without
 * Redis.
 */
export function recomputeRejectColumns(counts: Record<CountableRejectReason, number>): {
  spamClicks: number;
  rateLimited: number;
  outOfWindow: number;
} {
  return {
    spamClicks: counts.BOT_UA + counts.BOT_HEADERS,
    rateLimited: counts.RATE_LIMIT,
    outOfWindow: counts.OUT_OF_WINDOW,
  };
}

export type RollupDayResult = {
  day: string;
  /** Number of link rows in this day's plan (written when apply, reported always). */
  linkRows: number;
  /** Whether the reject bucket for this day is written (or would be, in a dry-run). */
  rejectRow: boolean;
  /** ClickLog rows with linkId=null on this day; logged only, never written to DailyStat. */
  orphanClicks: number;
};

export type RollupResult = {
  days: RollupDayResult[];
  rowsWritten: number;
  apply: boolean;
};

type DayPlan = {
  day: string;
  dayStart: Date;
  linkRows: Array<{ linkId: string; campaignId: string | null; counts: DailyStatCounts }>;
  rejectCounts: { spamClicks: number; rateLimited: number; outOfWindow: number };
  orphanClicks: number;
};

/**
 * The set of UTC days to roll up = UNION of:
 *   a) distinct UTC days that actually have ClickLog rows in [fromDay, toDay];
 *   b) UTC days parsed from SCAN of rl:rej:* keys (so a day that has ONLY reject counters —
 *      no valid click — still gets a reject bucket; it must not be skipped).
 * Both are clamped to [fromDay, toDay]. Sorted ascending.
 */
async function collectRollupDays(fromDay: string, toDay: string): Promise<string[]> {
  const prisma = getPrisma();
  const daySet = new Set<string>();

  const rangeStart = new Date(dayKeyToUtcMs(fromDay));
  const rangeEnd = new Date(dayKeyToUtcMs(toDay) + MS_PER_DAY);
  const clickRows = await prisma.clickLog.findMany({
    where: { createdAt: { gte: rangeStart, lt: rangeEnd } },
    select: { createdAt: true },
  });
  for (const row of clickRows) {
    daySet.add(dayKeyOf(row.createdAt));
  }

  const redis = getRedis();
  await waitForRedisReady(redis);
  const pattern = `${REDIS_KEY_PREFIX_REJECT_COUNTER}*`;
  let cursor = "0";
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", pattern, "COUNT", 500);
    cursor = next;
    for (const key of batch) {
      const day = key.slice(key.lastIndexOf(":") + 1);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day) && day >= fromDay && day <= toDay) {
        daySet.add(day);
      }
    }
  } while (cursor !== "0");

  return Array.from(daySet).sort();
}

/** Computes one day's plan: link rows (validClicks + uniqueVisitors), the reject bucket, orphans. */
async function planDay(day: string): Promise<DayPlan> {
  const prisma = getPrisma();
  const dayStart = startOfUtcDay(new Date(dayKeyToUtcMs(day)));
  const dayEnd = new Date(dayStart.getTime() + MS_PER_DAY);
  const createdAt = { gte: dayStart, lt: dayEnd };

  // (a) validClicks per link: group by (linkId, campaignId), REQUEST + isValid only. A link
  // belongs to exactly one campaign, so the (linkId, campaignId) grouping is really per-link;
  // we still collapse by linkId below so a (defensive) multi-campaign edge can never upsert
  // the same PK id twice.
  const grouped = await prisma.clickLog.groupBy({
    by: ["linkId", "campaignId"],
    where: { createdAt, stage: "REQUEST", isValid: true, linkId: { not: null } },
    _count: { _all: true },
  });
  const linkAgg = new Map<string, { campaignId: string | null; validClicks: number }>();
  for (const row of grouped) {
    if (row.linkId === null) continue;
    const existing = linkAgg.get(row.linkId);
    if (existing === undefined) {
      linkAgg.set(row.linkId, { campaignId: row.campaignId, validClicks: row._count._all });
    } else {
      existing.validClicks += row._count._all;
      if (existing.campaignId === null) existing.campaignId = row.campaignId;
    }
  }

  // (b) uniqueVisitors per link: Prisma has no COUNT(DISTINCT ...). Fetch distinct
  // (linkId, visitorSessionId) pairs and tally per link in JS. Both fields are selected so
  // the de-duplication key is complete regardless of whether Prisma dedups in SQL or in
  // memory; only linkId is used in the tally. NO $queryRaw.
  const pairs = await prisma.clickLog.findMany({
    where: {
      createdAt,
      stage: "REQUEST",
      isValid: true,
      linkId: { not: null },
      visitorSessionId: { not: null },
    },
    distinct: ["linkId", "visitorSessionId"],
    select: { linkId: true, visitorSessionId: true },
  });
  const uniqueByLink = new Map<string, number>();
  for (const row of pairs) {
    if (row.linkId === null) continue;
    uniqueByLink.set(row.linkId, (uniqueByLink.get(row.linkId) ?? 0) + 1);
  }

  // (c) orphanClicks: rows with no link in this day. Logged only; never in DailyStat and
  // never folded into the reject bucket.
  const orphanClicks = await prisma.clickLog.count({
    where: { createdAt, linkId: null },
  });

  // (d) reject counters: one MGET, never throws. Global per UTC day → only the reject bucket.
  const rejectCounts = recomputeRejectColumns(await readRejectCountsForDay(day));

  const linkRows = Array.from(linkAgg.entries()).map(([linkId, agg]) => ({
    linkId,
    campaignId: agg.campaignId,
    counts: {
      validClicks: agg.validClicks,
      uniqueVisitors: uniqueByLink.get(linkId) ?? 0,
      // Global reject counters do NOT belong to a single link (decision 4).
      spamClicks: 0,
      rateLimited: 0,
      outOfWindow: 0,
    } satisfies DailyStatCounts,
  }));

  return { day, dayStart, linkRows, rejectCounts, orphanClicks };
}

/**
 * Runs the rollup over [fromDay, toDay] (inclusive, UTC). apply=false is a dry-run: the full
 * plan is computed and returned, but nothing is written and rowsWritten stays 0.
 *
 * Idempotent: a second apply over the same range writes the same rows with the same values
 * (mergeMax against the just-written row is a no-op).
 */
export async function runRollup(args: {
  fromDay: string;
  toDay: string;
  apply: boolean;
}): Promise<RollupResult> {
  const { fromDay, toDay, apply } = args;
  const result: RollupResult = { days: [], rowsWritten: 0, apply };

  if (dayKeyToUtcMs(fromDay) > dayKeyToUtcMs(toDay)) {
    return result;
  }

  const prisma = getPrisma();
  const days = await collectRollupDays(fromDay, toDay);

  const plans: DayPlan[] = [];
  for (const day of days) {
    plans.push(await planDay(day));
  }

  // Read every DailyStat row we are about to touch in ONE query so mergeMax sees the current
  // stored value (decision 3).
  const ids: string[] = [];
  for (const plan of plans) {
    ids.push(dailyStatId(plan.day, null));
    for (const linkRow of plan.linkRows) {
      ids.push(dailyStatId(plan.day, linkRow.linkId));
    }
  }

  const existingMap = new Map<string, DailyStatCounts>();
  if (ids.length > 0) {
    const existingRows = await prisma.dailyStat.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        validClicks: true,
        spamClicks: true,
        rateLimited: true,
        outOfWindow: true,
        uniqueVisitors: true,
      },
    });
    for (const row of existingRows) {
      existingMap.set(row.id, {
        validClicks: row.validClicks,
        spamClicks: row.spamClicks,
        rateLimited: row.rateLimited,
        outOfWindow: row.outOfWindow,
        uniqueVisitors: row.uniqueVisitors,
      });
    }
  }

  for (const plan of plans) {
    for (const linkRow of plan.linkRows) {
      const id = dailyStatId(plan.day, linkRow.linkId);
      const final = mergeMax(existingMap.get(id) ?? null, linkRow.counts);
      if (apply) {
        await prisma.dailyStat.upsert({
          where: { id },
          create: {
            id,
            day: plan.dayStart,
            campaignId: linkRow.campaignId,
            linkId: linkRow.linkId,
            ...final,
          },
          // Identity columns (day/campaignId/linkId) are NOT rewritten on update.
          update: { ...final },
        });
        result.rowsWritten += 1;
      }
    }

    // Reject bucket: write it when there is a non-zero reject count OR when a bucket already
    // exists (so a post-retention re-run still MAX-preserves the historical reject numbers).
    const rejectId = dailyStatId(plan.day, null);
    const rejectRecomputed: DailyStatCounts = {
      validClicks: 0,
      uniqueVisitors: 0,
      spamClicks: plan.rejectCounts.spamClicks,
      rateLimited: plan.rejectCounts.rateLimited,
      outOfWindow: plan.rejectCounts.outOfWindow,
    };
    const rejectTotal =
      rejectRecomputed.spamClicks + rejectRecomputed.rateLimited + rejectRecomputed.outOfWindow;
    const existingReject = existingMap.get(rejectId) ?? null;
    const shouldWriteReject = rejectTotal > 0 || existingReject !== null;

    if (shouldWriteReject) {
      const final = mergeMax(existingReject, rejectRecomputed);
      if (apply) {
        await prisma.dailyStat.upsert({
          where: { id: rejectId },
          create: {
            id: rejectId,
            day: plan.dayStart,
            campaignId: null,
            linkId: null,
            ...final,
          },
          update: { ...final },
        });
        result.rowsWritten += 1;
      }
    }

    result.days.push({
      day: plan.day,
      linkRows: plan.linkRows.length,
      rejectRow: shouldWriteReject,
      orphanClicks: plan.orphanClicks,
    });
  }

  return result;
}
