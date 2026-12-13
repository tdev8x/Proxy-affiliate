import "server-only";

import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";
import { invalidateSettingCache, readSettingsVersion } from "@/lib/settings/read";
import { SETTING_KEYS } from "@/lib/settings/registry";

import {
  computeCutoff,
  dayKeyOf,
  dayKeyToUtcMs,
  planRetention,
  runRetention,
  startOfUtcDay,
} from "./retention";
import { runRollup, type RollupDayResult } from "./rollup";

/**
 * The A6 maintenance operations behind /admin/settings: one rollup+retention job and one
 * settings-cache sync. Both are thin, apply=false-by-default orchestration over the D44 and
 * D50 libraries; this module owns the WINDOW and the ordering, nothing else.
 *
 * WINDOW (DECISION-E) — fromDay comes from the OLDEST ClickLog day, not today - retentionDays.
 * Otherwise a day older than the window can never be rolled up, and runRetention (which only
 * deletes rolled-up days) will leave it in place forever — silent unbounded growth, which is
 * the exact failure D44 exists to prevent. The backfill is capped at MAX_BACKFILL_DAYS so one
 * click cannot fan out into thousands of per-day queries inside a single request.
 *
 * ORDER — rollup FIRST, retention SECOND. Retention deletes the ClickLog of rolled-up days;
 * running it first would destroy the source the rollup needs for those days.
 *
 * PREVIEW WRITES NOTHING. previewMaintenance runs runRollup with apply=false, reads counts,
 * and returns — no DEL, no upsert, no INCR. Both preview and apply resolve the window from
 * the SAME `now`, which is what makes the confirmation dialog's numbers trustworthy.
 *
 * PREVIEW ROLLUP INVARIANT (D60). The rolledUpDays a preview sees must be
 * DailyStat ∪ rollupPlan.days. The rollup this preview describes runs BEFORE retention in
 * the apply path, so the days it is ABOUT TO create have to be treated as already rolled
 * up; otherwise every such day is misclassified as skippedOldDays ("never cleaned") while
 * apply actually deletes it, and candidateClicks collapses to 0. The union is a pure
 * in-memory set operation, so the preview still writes nothing.
 */

const MS_PER_DAY = 86_400_000;

/**
 * Upper bound on the backfill window, in UTC days. The oldest ClickLog day is clamped to
 * today - MAX_BACKFILL_DAYS so a very old first row cannot make one preview run a per-day
 * query for every day since the beginning of time.
 */
export const MAX_BACKFILL_DAYS = 400;

/**
 * Per-run cap on how many days retention may delete, mirroring runRetention's
 * `maxDaysPerRun` default (400). A preview that ignores it over-reports as soon as the
 * overdue history exceeds this many days, so the UI and the A6 parity gate consume
 * `deleteDays` — candidateDays clipped to this cap — rather than the full overdue set.
 */
export const MAX_DAYS_PER_RUN = 400;

/** Reject reasons counted per UTC day by the D44 rollup (four rl:rej:* keys per day). */
const REJECT_KEYS_PER_DAY = 4;

export type MaintenanceWindow = {
  readonly retentionDays: number;
  /** Inclusive first day to roll up, UTC "YYYY-MM-DD". */
  readonly fromDay: string;
  /** Inclusive last day to roll up, UTC "YYYY-MM-DD" — always dayKeyOf(now). */
  readonly toDay: string;
  /** Retention cutoff day from computeCutoff. */
  readonly cutoffDay: string;
  /** True when MAX_BACKFILL_DAYS clipped fromDay. */
  readonly truncated: boolean;
};

/**
 * Pure window assembler. No I/O — the caller resolves the oldest ClickLog day first, which
 * keeps this unit-testable and keeps the single findFirst in resolveMaintenanceWindow.
 *
 * oldestClickLogDay === null (empty ClickLog) collapses the window to today only: there is
 * nothing to roll up, so the preview honestly reports zeroes instead of a fake span.
 */
export function assembleMaintenanceWindow(args: {
  now: Date;
  retentionDays: number;
  oldestClickLogDay: string | null;
}): MaintenanceWindow {
  const { now, retentionDays, oldestClickLogDay } = args;
  const toDay = dayKeyOf(now);
  const { cutoffDay } = computeCutoff(now, retentionDays);

  const backfillFloorDay = dayKeyOf(
    new Date(startOfUtcDay(now).getTime() - MAX_BACKFILL_DAYS * MS_PER_DAY),
  );

  let fromDay = toDay;
  let truncated = false;
  if (oldestClickLogDay !== null) {
    if (dayKeyToUtcMs(oldestClickLogDay) < dayKeyToUtcMs(backfillFloorDay)) {
      fromDay = backfillFloorDay;
      truncated = true;
    } else {
      fromDay = oldestClickLogDay;
    }
  }

  return { retentionDays, fromDay, toDay, cutoffDay, truncated };
}

/**
 * Resolves the oldest ClickLog day (one indexed findFirst on createdAt) and assembles the
 * window. The single DB read in this module's window path.
 */
export async function resolveMaintenanceWindow(
  now: Date,
  retentionDays: number,
): Promise<MaintenanceWindow> {
  const oldest = await getPrisma().clickLog.findFirst({
    orderBy: { createdAt: "asc" },
    select: { createdAt: true },
  });
  return assembleMaintenanceWindow({
    now,
    retentionDays,
    oldestClickLogDay: oldest === null ? null : dayKeyOf(oldest.createdAt),
  });
}

export type MaintenancePreview = {
  readonly window: MaintenanceWindow;
  readonly rollup: {
    /** What runRollup(apply:false) planned — the per-day dry-run result. */
    readonly days: readonly RollupDayResult[];
    /** Sum over days of (linkRows + (rejectRow ? 1 : 0)). */
    readonly rowsWouldWrite: number;
    /**
     * Sum of day.orphanClicks over rollupPlan.days. ClickLog rows with linkId = null are
     * never written to DailyStat (rollup.ts) yet retention deletes them, so they are lost
     * with no aggregate; reporting the number at least makes that loss visible before the
     * operator confirms. No schema change: this is computed, not stored.
     */
    readonly orphanClicks: number;
  };
  readonly retention: {
    /** Rolled up AND overdue — the full overdue set, kept for diagnosis. */
    readonly candidateDays: readonly string[];
    /**
     * candidateDays clipped to MAX_DAYS_PER_RUN — exactly the days runRetention would
     * delete in this run. The UI and the A6 parity gate consume this, never candidateDays.
     */
    readonly deleteDays: readonly string[];
    /** Rolled up, still inside the window — kept. */
    readonly keptDays: readonly string[];
    /** Overdue but NOT rolled up — would survive (the DECISION-E regression signal). */
    readonly skippedOldDays: readonly string[];
    /** Exact ClickLog rows inside deleteDays (the days this run actually deletes). */
    readonly candidateClicks: number;
    /**
     * UPPER BOUND on reject keys deleted = deleteDays.length * 4. DEL of a missing key
     * returns 0 and DailyStat (hence the candidate-day set) is never trimmed by retention,
     * so the count of days older than the cutoff grows without bound while most of them
     * have no reject keys left. Measured: 4 candidate days predicted 16, runRetention
     * actually removed 0. Never present this as an exact figure.
     */
    readonly deleteRejectKeysUpperBound: number;
    /**
     * @deprecated UI-compat alias of deleteRejectKeysUpperBound. The /admin/settings panel
     * still renders this field and is outside this task's allowed edit set; it now carries
     * the same UPPER-BOUND value, never an exact count.
     */
    readonly candidateRejectKeys: number;
  };
};

/**
 * Dry-run the whole maintenance operation. Reads only; never writes Postgres or Redis.
 */
export async function previewMaintenance(now: Date): Promise<MaintenancePreview> {
  const retentionDays = getEnv().CLICK_LOG_RETENTION_DAYS;
  const window = await resolveMaintenanceWindow(now, retentionDays);

  const rollupPlan = await runRollup({
    fromDay: window.fromDay,
    toDay: window.toDay,
    apply: false,
  });
  const rowsWouldWrite = rollupPlan.days.reduce(
    (sum, day) => sum + day.linkRows + (day.rejectRow ? 1 : 0),
    0,
  );
  const orphanClicks = rollupPlan.days.reduce((sum, day) => sum + day.orphanClicks, 0);

  const prisma = getPrisma();
  const rolledUpRows = await prisma.dailyStat.findMany({
    distinct: ["day"],
    select: { day: true },
  });
  // The rollup this preview describes runs BEFORE retention, so its outcome must be included
  // in rolledUpDays; otherwise every day it is about to create is reported as never-rolled-up
  // (skippedOldDays) even though apply will delete it, and candidateClicks collapses to 0.
  // This union is pure and in-memory, so the preview stays write-free.
  const rolledUpDays = Array.from(
    new Set([
      ...rolledUpRows.map((row) => dayKeyOf(row.day)),
      ...rollupPlan.days.map((day) => day.day),
    ]),
  );

  // observedDays: every UTC day that still has ClickLog data older than the cutoff, unioned
  // with the rollup plan's day list. This is what makes skippedOldDays meaningful (an overdue
  // day that was never rolled up would survive the delete and must be surfaced). Only rows
  // OLDER than the cutoff are scanned; after DECISION-E that is at most MAX_BACKFILL_DAYS of
  // days in the normal case.
  const { cutoffMs } = computeCutoff(now, retentionDays);
  const cutoffDate = new Date(cutoffMs);
  const oldRows = await prisma.clickLog.findMany({
    where: { createdAt: { lt: cutoffDate } },
    select: { createdAt: true },
  });
  const observedDays = Array.from(
    new Set([
      ...rollupPlan.days.map((day) => day.day),
      ...oldRows.map((row) => dayKeyOf(row.createdAt)),
    ]),
  );

  const plan = planRetention({
    now,
    retentionDays,
    rolledUpDays,
    observedDays,
  });

  // runRetention deletes at most MAX_DAYS_PER_RUN days per call, so the preview must clip to
  // the same set or it over-reports the moment the overdue history exceeds the cap.
  const deleteDays = plan.candidateDays.slice(0, MAX_DAYS_PER_RUN);

  // Exact row count per day retention will actually delete — one count per day, the same
  // [dayStart, dayStart + MS_PER_DAY) predicate runRetention uses.
  let candidateClicks = 0;
  for (const day of deleteDays) {
    const dayStartMs = dayKeyToUtcMs(day);
    candidateClicks += await prisma.clickLog.count({
      where: {
        createdAt: { gte: new Date(dayStartMs), lt: new Date(dayStartMs + MS_PER_DAY) },
      },
    });
  }

  // An upper bound, not an exact count: DEL of a missing key returns 0 and DailyStat (hence
  // the candidate-day set) is never trimmed, so old days accumulate while most have no reject
  // keys left. Measured: 4 candidate days predicted 16, runRetention actually removed 0.
  const deleteRejectKeysUpperBound = deleteDays.length * REJECT_KEYS_PER_DAY;

  return {
    window,
    rollup: { days: rollupPlan.days, rowsWouldWrite, orphanClicks },
    retention: {
      candidateDays: plan.candidateDays,
      deleteDays,
      keptDays: plan.keptDays,
      skippedOldDays: plan.skippedOldDays,
      candidateClicks,
      deleteRejectKeysUpperBound,
      // UI-compat alias (panel is outside this task's edit set); same upper bound, not exact.
      candidateRejectKeys: deleteRejectKeysUpperBound,
    },
  };
}

export type MaintenanceApplyResult = {
  readonly window: MaintenanceWindow;
  readonly rollupRowsWritten: number;
  readonly rollupDays: number;
  readonly retentionDeletedDays: readonly string[];
  readonly retentionDeletedClicks: number;
  readonly retentionDeletedRejectKeys: number;
};

/**
 * Execute the maintenance operation. Rollup FIRST, retention SECOND (order is load-bearing).
 * Failures are NOT caught here; the Server Action wrapper decides how to report them.
 */
export async function applyMaintenance(now: Date): Promise<MaintenanceApplyResult> {
  const retentionDays = getEnv().CLICK_LOG_RETENTION_DAYS;
  const window = await resolveMaintenanceWindow(now, retentionDays);

  const rollup = await runRollup({
    fromDay: window.fromDay,
    toDay: window.toDay,
    apply: true,
  });

  const retention = await runRetention({
    now,
    retentionDays,
    apply: true,
  });

  return {
    window,
    rollupRowsWritten: rollup.rowsWritten,
    rollupDays: rollup.days.length,
    retentionDeletedDays: retention.deletedDays,
    retentionDeletedClicks: retention.deletedClicks,
    retentionDeletedRejectKeys: retention.deletedRejectKeys,
  };
}

export type SettingsSyncResult = {
  readonly keysInvalidated: number;
  readonly version: number;
};

/**
 * Settings-cache sync (DECISION-B). This is NOT a global DEL settings:* — the P1-4 security
 * rule retired that, so every write path goes through invalidateSettingCache(key) and there
 * stays exactly ONE invalidation code path in the codebase. The accepted cost of looping is
 * that cfgver:counter increments once per key (15 INCRs per click) instead of once; the
 * counter is a monotonic version marker and no arithmetic depends on the delta, so this is
 * harmless.
 */
export async function syncSettingsCache(): Promise<SettingsSyncResult> {
  for (const key of SETTING_KEYS) {
    await invalidateSettingCache(key);
  }
  const version = await readSettingsVersion();
  return { keysInvalidated: SETTING_KEYS.length, version };
}
