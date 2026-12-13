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


const MS_PER_DAY = 86_400_000;

export const MAX_BACKFILL_DAYS = 400;

export const MAX_DAYS_PER_RUN = 400;

const REJECT_KEYS_PER_DAY = 4;

export type MaintenanceWindow = {
  readonly retentionDays: number;
  readonly fromDay: string;
  readonly toDay: string;
  readonly cutoffDay: string;
  readonly truncated: boolean;
};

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
    readonly days: readonly RollupDayResult[];
    readonly rowsWouldWrite: number;
    readonly orphanClicks: number;
  };
  readonly retention: {
    readonly candidateDays: readonly string[];
    readonly deleteDays: readonly string[];
    readonly keptDays: readonly string[];
    readonly skippedOldDays: readonly string[];
    readonly candidateClicks: number;
    readonly deleteRejectKeysUpperBound: number;
    readonly candidateRejectKeys: number;
  };
};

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
  const rolledUpDays = Array.from(
    new Set([
      ...rolledUpRows.map((row) => dayKeyOf(row.day)),
      ...rollupPlan.days.map((day) => day.day),
    ]),
  );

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

  const deleteDays = plan.candidateDays.slice(0, MAX_DAYS_PER_RUN);

  let candidateClicks = 0;
  for (const day of deleteDays) {
    const dayStartMs = dayKeyToUtcMs(day);
    candidateClicks += await prisma.clickLog.count({
      where: {
        createdAt: { gte: new Date(dayStartMs), lt: new Date(dayStartMs + MS_PER_DAY) },
      },
    });
  }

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

export async function syncSettingsCache(): Promise<SettingsSyncResult> {
  for (const key of SETTING_KEYS) {
    await invalidateSettingCache(key);
  }
  const version = await readSettingsVersion();
  return { keysInvalidated: SETTING_KEYS.length, version };
}
