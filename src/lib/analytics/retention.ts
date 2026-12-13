import "server-only";

import type { CountableRejectReason } from "@/lib/anti-spam/reject-counter";
import { rejectCounterKey } from "@/lib/anti-spam/reject-counter";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";


const REJECT_REASONS: readonly CountableRejectReason[] = [
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "OUT_OF_WINDOW",
];

const MS_PER_DAY = 86_400_000;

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

export function startOfUtcDay(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate()));
}

export function dayKeyOf(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function dayKeyToUtcMs(day: string): number {
  const [year, month, dayOfMonth] = day.split("-").map((part) => Number.parseInt(part, 10));
  return Date.UTC(year ?? 0, (month ?? 1) - 1, dayOfMonth ?? 1);
}

export function computeCutoff(
  now: Date,
  retentionDays: number,
): { cutoffMs: number; cutoffDay: string } {
  const cutoffMs = startOfUtcDay(now).getTime() - retentionDays * MS_PER_DAY;
  return { cutoffMs, cutoffDay: dayKeyOf(new Date(cutoffMs)) };
}

export type RetentionPlan = {
  candidateDays: string[];
  keptDays: string[];
  skippedOldDays: string[];
};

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

const DELETE_BATCH = 5000;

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
  if (days.length === 0) {
    return result;
  }
  const redis = getRedis();
  await waitForRedisReady(redis);

  for (const day of days) {
    const dayStartMs = dayKeyToUtcMs(day);
    const dayStart = new Date(dayStartMs);
    const dayEnd = new Date(dayStartMs + MS_PER_DAY);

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
