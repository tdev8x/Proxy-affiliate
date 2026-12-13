import "server-only";

import {
  readRejectCountsForDay,
  type CountableRejectReason,
} from "@/lib/anti-spam/reject-counter";
import { REDIS_KEY_PREFIX_REJECT_COUNTER } from "@/lib/config/constants";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";

import { dayKeyOf, dayKeyToUtcMs, startOfUtcDay, waitForRedisReady } from "./retention";


const MS_PER_DAY = 86_400_000;

export type DailyStatCounts = {
  validClicks: number;
  spamClicks: number;
  rateLimited: number;
  outOfWindow: number;
  uniqueVisitors: number;
};

export function dailyStatId(day: string, linkId: string | null): string {
  return linkId === null ? `ds:${day}:reject` : `ds:${day}:${linkId}`;
}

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
  linkRows: number;
  rejectRow: boolean;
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

async function planDay(day: string): Promise<DayPlan> {
  const prisma = getPrisma();
  const dayStart = startOfUtcDay(new Date(dayKeyToUtcMs(day)));
  const dayEnd = new Date(dayStart.getTime() + MS_PER_DAY);
  const createdAt = { gte: dayStart, lt: dayEnd };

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

  const orphanClicks = await prisma.clickLog.count({
    where: { createdAt, linkId: null },
  });

  const rejectCounts = recomputeRejectColumns(await readRejectCountsForDay(day));

  const linkRows = Array.from(linkAgg.entries()).map(([linkId, agg]) => ({
    linkId,
    campaignId: agg.campaignId,
    counts: {
      validClicks: agg.validClicks,
      uniqueVisitors: uniqueByLink.get(linkId) ?? 0,
      spamClicks: 0,
      rateLimited: 0,
      outOfWindow: 0,
    } satisfies DailyStatCounts,
  }));

  return { day, dayStart, linkRows, rejectCounts, orphanClicks };
}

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
          update: { ...final },
        });
        result.rowsWritten += 1;
      }
    }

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
