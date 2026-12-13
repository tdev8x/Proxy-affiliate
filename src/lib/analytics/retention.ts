import "server-only";

import type { CountableRejectReason } from "@/lib/anti-spam/reject-counter";
import { rejectCounterKey } from "@/lib/anti-spam/reject-counter";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";

/**
 * ClickLog retention (D50) — the job that deletes telemetry older than
 * CLICK_LOG_RETENTION_DAYS.
 *
 * Three load-bearing rules, decided by the PM and NOT to be "improved" here:
 *
 * 1. UTC CUTOFF, never campaign timezone. ClickLog.createdAt is a timestamptz and the
 *    rl:rej:* counters are keyed by the UTC day (utcDayKey). If ClickLog were trimmed by
 *    one timezone and the counters by another, a day would be half-deleted. Campaign
 *    timezone governs how DailyStat rows are bucketed (window.ts) — an accounting concern
 *    for the D44 rollup — not what D50 trims. This divergence is deliberate.
 *
 * 2. RETENTION IS A LOWER BOUND, never an upper bound. The cutoff is
 *    startOfUtcDay(now) - retentionDays * 86_400_000, and a day is only eligible when its
 *    UTC midnight is STRICTLY BEFORE that cutoff. So we always keep AT LEAST
 *    retentionDays full days and never delete more than configured. No getDate(), no local
 *    time, no Intl formatter — Date.UTC and toISOString only, matching utcDayKey.
 *
 * 3. ONLY DELETE A DAY THAT HAS BEEN ROLLED UP. The deletable set is
 *    (SELECT DISTINCT day FROM "DailyStat") ∩ { d : eligible(d) }. Until the D44 rollup
 *    exists, DailyStat is empty, so the job is a NO-OP that deletes zero rows. That is the
 *    CORRECT behaviour, not a bug: skipping un-rolled-up data is safer than deleting data
 *    that was never summarised. When D44 lands, the job starts working with no code change.
 *
 * VisitorSession is intentionally OUT of scope: this task only trims ClickLog and the
 * reject counters. Deleting sessions would break the dedup ring / clickCount bookkeeping
 * for visitors still active within the window, and is a separate lifecycle decision.
 */

/** The four counted reject reasons the D44 rollup consumes (see reject-counter.ts). */
const REJECT_REASONS: readonly CountableRejectReason[] = [
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "OUT_OF_WINDOW",
];

const MS_PER_DAY = 86_400_000;

/**
 * Waits for the Redis client to be "ready". ioredis runs with
 * enableOfflineQueue=false, so the first command issued before "ready" is REJECTED rather
 * than queued. The request path swallows that rejection; this maintenance job waits instead
 * so the first DEL does not fail.
 */
export async function waitForRedisReady(redis: ReturnType<typeof getRedis>): Promise<void> {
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

/**
 * Midnight UTC of `at`. Uses Date.UTC(getUTCFullYear, getUTCMonth, getUTCDate) and nothing
 * else, so the result is independent of the reading server's locale.
 */
export function startOfUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

/**
 * UTC day key, YYYY-MM-DD — the exact shape of reject-counter.ts's utcDayKey, so the trim
 * range and the counter keys agree byte-for-byte. Do NOT use local time here.
 */
export function dayKeyOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Inverse of dayKeyOf for a "YYYY-MM-DD" key: UTC milliseconds at midnight of that day.
 * Parsed explicitly with Date.UTC so "2026-08-20" never depends on the host timezone.
 */
export function dayKeyToUtcMs(day: string): number {
  const [year, month, dayOfMonth] = day.split("-").map((part) => Number.parseInt(part, 10));
  return Date.UTC(year ?? 0, (month ?? 1) - 1, dayOfMonth ?? 1);
}

/**
 * The retention cutoff: startOfUtcDay(now) - retentionDays days. A day is eligible for
 * deletion iff dayKeyToUtcMs(day) < cutoffMs. Because the comparison is strict and the
 * cutoff is a whole-day boundary, exactly retentionDays full UTC days are kept.
 */
export function computeCutoff(
  now: Date,
  retentionDays: number,
): { cutoffMs: number; cutoffDay: string } {
  const cutoffMs = startOfUtcDay(now).getTime() - retentionDays * MS_PER_DAY;
  return { cutoffMs, cutoffDay: dayKeyOf(new Date(cutoffMs)) };
}

export type RetentionPlan = {
  /** Rolled up AND overdue — the days this run may delete, ascending. */
  candidateDays: string[];
  /** Rolled up but still inside the retention window — logged for cross-checking. */
  keptDays: string[];
  /** Overdue but NOT rolled up — skipped for safety, ascending. */
  skippedOldDays: string[];
};

/**
 * Pure planner: no I/O, so it is unit-testable without a database.
 *
 * `rolledUpDays` is the DISTINCT day set from DailyStat. `observedDays` is the set of days
 * that actually have data (e.g. distinct ClickLog days); it exists ONLY to report
 * skippedOldDays — days that are old enough to delete but were never rolled up. When
 * `observedDays` is omitted it defaults to `rolledUpDays`, which makes skippedOldDays empty
 * (a real run has no evidence of a non-rolled-up day unless one is supplied). The safety
 * decision — candidateDays = rolledUp ∩ eligible — never depends on observedDays.
 */
export function planRetention(args: {
  now: Date;
  retentionDays: number;
  rolledUpDays: string[];
  observedDays?: string[];
}): RetentionPlan {
  const { cutoffMs } = computeCutoff(args.now, args.retentionDays);

  const rolledUp = Array.from(new Set(args.rolledUpDays)).sort();
  const observed =
    args.observedDays !== undefined ? Array.from(new Set(args.observedDays)) : rolledUp;
  const rolledUpSet = new Set(rolledUp);

  const candidateDays: string[] = [];
  const keptDays: string[] = [];
  for (const day of rolledUp) {
    if (dayKeyToUtcMs(day) < cutoffMs) {
      candidateDays.push(day);
    } else {
      keptDays.push(day);
    }
  }

  const skippedOldDays: string[] = [];
  for (const day of observed) {
    if (dayKeyToUtcMs(day) < cutoffMs && !rolledUpSet.has(day)) {
      skippedOldDays.push(day);
    }
  }
  skippedOldDays.sort();

  return { candidateDays, keptDays, skippedOldDays };
}

export type RetentionResult = {
  deletedDays: string[];
  deletedClicks: number;
  deletedRejectKeys: number;
};

/** Rows fetched per delete batch; keeps a single ClickLog day from holding a huge tx. */
const DELETE_BATCH = 5000;

/**
 * Execute (or dry-run) the retention plan. Reads DISTINCT day FROM "DailyStat" (via Prisma
 * distinct, no raw SQL), plans, and — only when `apply` is true — deletes per candidate day:
 *   a) ClickLog rows whose createdAt falls in [dayStart, dayEnd) of that UTC day, batched;
 *   b) the four rl:rej:<reason>:<day> counters via rejectCounterKey (never a literal key).
 *
 * `apply=false` (the default at the CLI) deletes nothing and returns a zeroed result. The
 * operation is idempotent: a second apply over the same `now` finds no ClickLog rows and no
 * counters, so deletedClicks and deletedRejectKeys are both 0.
 */
export async function runRetention(args: {
  now: Date;
  retentionDays: number;
  apply: boolean;
  maxDaysPerRun?: number;
}): Promise<RetentionResult> {
  const maxDaysPerRun = args.maxDaysPerRun ?? 400;
  const result: RetentionResult = {
    deletedDays: [],
    deletedClicks: 0,
    deletedRejectKeys: 0,
  };

  const prisma = getPrisma();
  const rolledUpRows = await prisma.dailyStat.findMany({
    distinct: ["day"],
    select: { day: true },
  });
  const rolledUpDays = rolledUpRows.map((row) => dayKeyOf(row.day));

  const plan = planRetention({
    now: args.now,
    retentionDays: args.retentionDays,
    rolledUpDays,
  });

  if (!args.apply) {
    return result;
  }

  const days = plan.candidateDays.slice(0, maxDaysPerRun);
  // A no-op run (empty DailyStat, the current state until D44 lands) never depends on
  // Redis: there is nothing to DEL. When there is work, the client runs with
  // enableOfflineQueue=false, so a command issued before "ready" is REJECTED rather than
  // queued; the request path swallows that, but this job must wait for readiness or it would
  // fail on the first DEL.
  if (days.length === 0) {
    return result;
  }
  const redis = getRedis();
  await waitForRedisReady(redis);

  for (const day of days) {
    const dayStartMs = dayKeyToUtcMs(day);
    const dayStart = new Date(dayStartMs);
    const dayEnd = new Date(dayStartMs + MS_PER_DAY);

    // Batched delete: fetch a page of ids, delete that page, repeat until the day is empty.
    // The initial deleteMany would already be atomic per statement, but paging bounds the
    // transaction size and the ids IN-list for a very busy day.
    for (;;) {
      const ids = await prisma.clickLog.findMany({
        where: { createdAt: { gte: dayStart, lt: dayEnd } },
        select: { id: true },
        take: DELETE_BATCH,
      });
      if (ids.length === 0) {
        break;
      }
      const deleted = await prisma.clickLog.deleteMany({
        where: { id: { in: ids.map((row) => row.id) } },
      });
      result.deletedClicks += deleted.count;
      if (ids.length < DELETE_BATCH) {
        break;
      }
    }

    const keys = REJECT_REASONS.map((reason) => rejectCounterKey(reason, day));
    const removed = await redis.del(...keys);
    result.deletedRejectKeys += removed;

    result.deletedDays.push(day);
  }

  return result;
}
