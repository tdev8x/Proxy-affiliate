import "server-only";

import { REDIS_KEY_PREFIX_REJECT_COUNTER } from "@/lib/config/constants";
import { getRedis } from "@/lib/db/redis";


export type CountableRejectReason = "BOT_UA" | "BOT_HEADERS" | "RATE_LIMIT" | "OUT_OF_WINDOW";

const COUNTABLE_REASONS: readonly CountableRejectReason[] = [
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "OUT_OF_WINDOW",
];

export function isCountableRejectReason(value: unknown): value is CountableRejectReason {
  return typeof value === "string" && (COUNTABLE_REASONS as readonly string[]).includes(value);
}

function emptyCounts(): Record<CountableRejectReason, number> {
  return { BOT_UA: 0, BOT_HEADERS: 0, RATE_LIMIT: 0, OUT_OF_WINDOW: 0 };
}

function toCount(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function utcDayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function rejectCounterKey(reason: CountableRejectReason, day: string): string {
  return `${REDIS_KEY_PREFIX_REJECT_COUNTER}${reason.toLowerCase()}:${day}`;
}

export async function countReject(reason: CountableRejectReason, at: Date): Promise<boolean> {
  try {
    await getRedis().incr(rejectCounterKey(reason, utcDayKey(at)));
    return true;
  } catch {
    return false;
  }
}

export async function readRejectCount(reason: CountableRejectReason, day: string): Promise<number> {
  try {
    const raw = await getRedis().get(rejectCounterKey(reason, day));
    return raw === null ? 0 : toCount(raw);
  } catch {
    return 0;
  }
}

export async function readRejectCountsForDay(
  day: string,
): Promise<Record<CountableRejectReason, number>> {
  try {
    const keys = COUNTABLE_REASONS.map((reason) => rejectCounterKey(reason, day));
    const values = await getRedis().mget(...keys);
    const counts = emptyCounts();
    COUNTABLE_REASONS.forEach((reason, index) => {
      const raw = values[index];
      counts[reason] = raw === null || raw === undefined ? 0 : toCount(raw);
    });
    return counts;
  } catch {
    return emptyCounts();
  }
}
