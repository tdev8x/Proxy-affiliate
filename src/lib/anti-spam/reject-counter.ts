import "server-only";

import { REDIS_KEY_PREFIX_REJECT_COUNTER } from "@/lib/config/constants";
import { getRedis } from "@/lib/db/redis";

/**
 * Reject-reason counters: "why was this /r/[slug] request rejected?" recorded in Redis so the
 * D44 rollup can fill DailyStat.spamClicks / rateLimited / outOfWindow WITHOUT writing a
 * ClickLog row per rejected request. A bot flood must never cost a Postgres write per hit;
 * these counters cost one INCR per reject and are later consumed in bulk.
 *
 * DELIBERATELY NO TTL. A day-bucketed counter with an 86400s TTL created at 00:01 would die
 * at 00:01 the next day, so a rollup reading it at 00:30 would find nothing — silent data
 * loss with no error. These counters live until the rollup deletes the day. Redis runs with
 * noeviction (D45), so a TTL-less key is never evicted in the meantime; persistence is
 * appendonly with everysec fsync, so a restart loses at most ~1 second.
 *
 * The rollup consumes them as an ABSOLUTE MAXIMUM (spamClicks = MAX(current, counter)),
 * never as an increment: DailyStat rows are idempotent by deterministic id (D51), so an
 * increment would multiply the number every time the rollup re-runs. Every value here is an
 * absolute count for one UTC day, so recomputing from scratch yields the same number.
 *
 * DEGRADATION CONTRACT: nothing here throws. This client runs with
 * enableOfflineQueue=false / maxRetriesPerRequest=1, so the first command issued before
 * "ready" is REJECTED rather than queued. That rejection is caught:
 *   - the write function returns false (the write did not happen);
 *   - readRejectCount returns 0 (absent key OR a failed read are indistinguishable);
 *   - readRejectCountsForDay returns all-zero.
 * The reject response is therefore byte-identical whether Redis is up or down — the counter
 * is a diagnostic side-channel, never part of the visitor-facing contract.
 */

/**
 * The ONLY reject reasons that represent visitor misbehaviour and are worth counting.
 * Everything else (SAFE_MODE, NO_CAMPAIGN, NO_LINK_AVAILABLE, INVALID_TOKEN,
 * ALREADY_CLAIMED, IP_FLOOD, GEO_BLOCK, NONE) is an operator/configuration fault: counting
 * it would report "spam" during an outage and make the dashboard useless exactly when the
 * operator needs it.
 */
export type CountableRejectReason = "BOT_UA" | "BOT_HEADERS" | "RATE_LIMIT" | "OUT_OF_WINDOW";

const COUNTABLE_REASONS: readonly CountableRejectReason[] = [
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "OUT_OF_WINDOW",
];

/**
 * Runtime counterpart to CountableRejectReason. gate.reject is typed RejectReason (12 values)
 * while only four are countable, so a cast would compile but lie: a future gate rule producing
 * a fifth reason would silently write a counter no rollup reads. Callers narrow with this
 * instead, and an unrecognised reason simply counts nothing.
 */
export function isCountableRejectReason(value: unknown): value is CountableRejectReason {
  return typeof value === "string" && (COUNTABLE_REASONS as readonly string[]).includes(value);
}

function emptyCounts(): Record<CountableRejectReason, number> {
  return { BOT_UA: 0, BOT_HEADERS: 0, RATE_LIMIT: 0, OUT_OF_WINDOW: 0 };
}

/**
 * Same defensive integer coercion as toCount in rate-limit.ts: a non-integer or negative
 * value becomes 0, never NaN and never a throw.
 */
function toCount(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * UTC day key, YYYY-MM-DD. Uses toISOString().slice(0, 10) and nothing else: the writer and
 * the rollup must agree byte-for-byte, and only the ISO string is timezone-proof. Do NOT use
 * local time, getDate() or any locale formatter here.
 */
export function utcDayKey(at: Date): string {
  return at.toISOString().slice(0, 10);
}

/**
 * Builds the exact counter key: "rl:rej:<REASON_LOWERCASE>:<YYYY-MM-DD>". Exported so the
 * rollup and the probe agree on the format instead of re-deriving the string.
 */
export function rejectCounterKey(reason: CountableRejectReason, day: string): string {
  return `${REDIS_KEY_PREFIX_REJECT_COUNTER}${reason.toLowerCase()}:${day}`;
}

/**
 * Increments the reason counter for the UTC day of `at`. Uses a bare INCR with no TTL, so the
 * key never gains an expiry. Never throws; returns false on any failure (Redis unreachable).
 * Callers await this (a detached promise in a serverless runtime can be dropped) but ignore
 * the boolean for the response.
 */
export async function countReject(reason: CountableRejectReason, at: Date): Promise<boolean> {
  try {
    await getRedis().incr(rejectCounterKey(reason, utcDayKey(at)));
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads one counter for `day`. Never throws; returns 0 when the key is absent OR Redis fails
 * (the caller must not be able to tell those apart, so a Redis outage degrades to the same
 * "nothing counted" value a fresh day reports).
 */
export async function readRejectCount(reason: CountableRejectReason, day: string): Promise<number> {
  try {
    const raw = await getRedis().get(rejectCounterKey(reason, day));
    return raw === null ? 0 : toCount(raw);
  } catch {
    return 0;
  }
}

/**
 * Reads every counted reason for one day in a SINGLE round trip (MGET). Never throws; any
 * failure yields all-zero counts. The shape is exhaustive over CountableRejectReason, so the
 * rollup can map each key to its DailyStat column without an "is it present?" check.
 */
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
