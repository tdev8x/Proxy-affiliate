import "server-only";

import {
  RATE_LIMIT_UNKNOWN_KEY_PART,
  REDIS_KEY_PREFIX_CLAIM_REJECT_MIN,
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_RATE_LOGIN_MIN,
} from "@/lib/config/constants";
import { getRedis } from "@/lib/db/redis";

/**
 * Per-IP rate limiting backed by Redis. The two windows are independent counters:
 * a per-minute bucket that stops bursts and a per-day bucket that stops sustained abuse.
 *
 * Callers pass a stable key PART (see ipRateLimitKeyPart in context.ts) — never the raw
 * client IP. The prefix in constants.ts already namespaces the family, so the built key
 * reads like "rl:ip:min:v4:203.0.113.7": the part itself ("v4:203.0.113.7") is one unit
 * and any reader parsing a key must treat "v4:", "v6:" and "unknown" as that single unit
 * rather than splitting on every colon. The raw IP never appears in the key; only the
 * derived part does, so the key is safe to log for diagnostics but the URL/credentials
 * must never be logged alongside it.
 */

export type RateLimitWindow = "min" | "day";

export type RateLimitDecision = {
  readonly window: RateLimitWindow;
  readonly limit: number;
  readonly count: number;
  readonly allowed: boolean;
  readonly degraded: boolean;
};

/** TTL for the per-minute window, in seconds. */
const MIN_WINDOW_TTL_S = 60;
/** TTL for the per-day window, in seconds. */
const DAY_WINDOW_TTL_S = 86_400;

/**
 * Atomic INCR-then-EXPIRE. Doing both in one EVAL means a crash between the two steps
 * cannot leave a counter that never expires: the increment and the TTL are set together
 * or not at all. The TTL is applied only on the first increment (value === 1) so a fixed
 * window is not silently extended by every later hit.
 */
const CONSUME_SCRIPT = `
local current = redis.call('INCR', KEYS[1])
if current == 1 then
  redis.call('EXPIRE', KEYS[1], ARGV[1])
end
return current
`;

function prefixFor(window: RateLimitWindow): string {
  return window === "day" ? REDIS_KEY_PREFIX_RATE_IP_DAY : REDIS_KEY_PREFIX_RATE_IP_MIN;
}

function ttlFor(window: RateLimitWindow): number {
  return window === "day" ? DAY_WINDOW_TTL_S : MIN_WINDOW_TTL_S;
}

/**
 * Replaces an empty key part with the shared "unknown" bucket BEFORE building the key,
 * so a bare prefix (e.g. "rl:ip:min:") is never emitted and an unidentifiable client
 * still lands in one capped bucket instead of bypassing the limit.
 */
function normalizeKeyPart(keyPart: string): string {
  return typeof keyPart === "string" && keyPart.length > 0
    ? keyPart
    : RATE_LIMIT_UNKNOWN_KEY_PART;
}

function buildKey(window: RateLimitWindow, keyPart: string): string {
  return `${prefixFor(window)}${normalizeKeyPart(keyPart)}`;
}

/**
 * Coerces any caller-supplied limit into a safe non-negative integer. A negative, NaN or
 * infinite limit becomes 0 (which denies everything but still counts), never an exception.
 */
function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) {
    return 0;
  }
  const floored = Math.floor(limit);
  return floored > 0 ? floored : 0;
}

function toCount(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * SHARED BOUNDARY RULE — one rule, stated once, for BOTH functions below.
 *
 * consumeRateLimit and peekRateLimit answer the SAME question: "is this caller still
 * within its allowance after the counter stands at `count`?" Both therefore use
 * `allowed = count <= limit`. consume is the just-completed source of truth (it
 * increments first, then judges the resulting count); peek reports the conservative
 * answer a health check should give. The two now agree at count === limit by
 * construction, not as an accident of two different expressions.
 *
 * Consequence for limit 0: consume denies (count 1 <= 0 is false) while still
 * incrementing, and peek also denies, because the counter has already reached a limit
 * of zero.
 */

/**
 * Increments the window counter and reports a decision.
 *
 * `allowed` follows the SHARED BOUNDARY RULE above (`count <= limit`): this request is
 * admitted when the resulting count is within the limit (with limit 3, calls 1,2,3 are
 * admitted and the 4th is denied at count 4). This is the single source of truth for "was
 * I allowed?"; peekRateLimit cites the same rule instead of restating it.
 *
 * Degrades instead of throwing: this client runs with enableOfflineQueue=false and
 * maxRetriesPerRequest=1, so the first command issued before "ready" is REJECTED rather
 * than queued. That rejection is caught here and returned as degraded=true / allowed=true
 * — a cache outage must not stop paid traffic, and the caller is expected to count the
 * degradation (the health route surfaces it) rather than have the request fail.
 *
 * Never throws for any input: a negative limit, limit 0 or a malformed key part all
 * produce a decision. limit 0 yields allowed=false while the count still increments.
 */
export async function consumeRateLimit(
  window: RateLimitWindow,
  keyPart: string,
  limit: number,
): Promise<RateLimitDecision> {
  const effectiveLimit = normalizeLimit(limit);
  const key = buildKey(window, keyPart);

  try {
    const raw = await getRedis().eval(CONSUME_SCRIPT, 1, key, String(ttlFor(window)));
    const count = toCount(raw);
    return {
      window,
      limit: effectiveLimit,
      count,
      allowed: count <= effectiveLimit,
      degraded: false,
    };
  } catch {
    // Redis unreachable: allow the request and let the caller record the degradation.
    return {
      window,
      limit: effectiveLimit,
      count: 0,
      allowed: true,
      degraded: true,
    };
  }
}

/**
 * Login-scoped counter: identical atomic INCR+EXPIRE script and identical degrade
 * contract as consumeRateLimit, but a DIFFERENT key family ("rl:login:min:<part>").
 *
 * Why a separate function instead of a new RateLimitWindow: the window axis is time, not
 * purpose. Overloading it would make prefixFor depend on two axes and invite a caller to
 * pass "day" and silently receive the minute bucket. A purpose deserves its own entry
 * point. Only the minute window exists for login; there is no per-day login budget.
 *
 * Degrades exactly like consumeRateLimit: allowed=true + degraded=true on a Redis throw.
 * Auth MUST treat degraded as a denial — that inversion belongs to the caller, not here.
 */
export async function consumeLoginRateLimit(
  keyPart: string,
  limit: number,
): Promise<RateLimitDecision> {
  const effectiveLimit = normalizeLimit(limit);
  const key = `${REDIS_KEY_PREFIX_RATE_LOGIN_MIN}${normalizeKeyPart(keyPart)}`;

  try {
    const raw = await getRedis().eval(CONSUME_SCRIPT, 1, key, String(MIN_WINDOW_TTL_S));
    const count = toCount(raw);
    return {
      window: "min",
      limit: effectiveLimit,
      count,
      allowed: count <= effectiveLimit,
      degraded: false,
    };
  } catch {
    return {
      window: "min",
      limit: effectiveLimit,
      count: 0,
      allowed: true,
      degraded: true,
    };
  }
}

/**
 * Claim-reject write budget: the same atomic INCR+EXPIRE script and the same degrade
 * contract as consumeLoginRateLimit, on a THIRD key family ("rl:claim:reject:min:<part>").
 *
 * Why a separate entry point instead of a new RateLimitWindow value: the window axis is
 * time, not purpose. Overloading it would make prefixFor depend on two axes and invite a
 * caller to pass "day" and silently receive the minute bucket — exactly the reason login
 * has its own function. Only the minute window exists for this budget.
 *
 * The caller spends this counter ONLY on the claim endpoint's reject paths, so the paid
 * funnel (LANDING_VIEW + REDIRECT) never pays it: a successful claim must not consume any
 * of the diagnostic write budget.
 *
 * Degrades exactly like consumeLoginRateLimit: allowed=true + degraded=true on a Redis
 * throw. A suppression decision inverts that at the caller, not here.
 */
export async function consumeClaimRejectRateLimit(
  keyPart: string,
  limit: number,
): Promise<RateLimitDecision> {
  const effectiveLimit = normalizeLimit(limit);
  const key = `${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}${normalizeKeyPart(keyPart)}`;

  try {
    const raw = await getRedis().eval(CONSUME_SCRIPT, 1, key, String(MIN_WINDOW_TTL_S));
    const count = toCount(raw);
    return {
      window: "min",
      limit: effectiveLimit,
      count,
      allowed: count <= effectiveLimit,
      degraded: false,
    };
  } catch {
    return {
      window: "min",
      limit: effectiveLimit,
      count: 0,
      allowed: true,
      degraded: true,
    };
  }
}

/**
 * Reads the current window count without writing anything: a plain GET that treats
 * absence as 0. It must never create a key and never touch a TTL, so a health check can
 * report a visitor's remaining budget without spending any of it.
 *
 * `allowed` follows the SHARED BOUNDARY RULE above (`count <= limit`), the identical rule
 * consumeRateLimit uses — so at count === limit peek reports allowed=true as well; only a
 * count already past the limit (or a reached limit of 0) denies. As with consume, an
 * unreachable Redis degrades to degraded=true / allowed=true rather than throwing.
 */
export async function peekRateLimit(
  window: RateLimitWindow,
  keyPart: string,
  limit: number,
): Promise<RateLimitDecision> {
  const effectiveLimit = normalizeLimit(limit);
  const key = buildKey(window, keyPart);

  try {
    const raw = await getRedis().get(key);
    const count = raw === null ? 0 : toCount(raw);
    return {
      window,
      limit: effectiveLimit,
      count,
      allowed: count <= effectiveLimit,
      degraded: false,
    };
  } catch {
    return {
      window,
      limit: effectiveLimit,
      count: 0,
      allowed: true,
      degraded: true,
    };
  }
}
