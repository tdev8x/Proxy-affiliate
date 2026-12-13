import "server-only";

import {
  RATE_LIMIT_UNKNOWN_KEY_PART,
  REDIS_KEY_PREFIX_CLAIM_REJECT_MIN,
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_RATE_LOGIN_MIN,
} from "@/lib/config/constants";
import { getRedis } from "@/lib/db/redis";


export type RateLimitWindow = "min" | "day";

export type RateLimitDecision = {
  readonly window: RateLimitWindow;
  readonly limit: number;
  readonly count: number;
  readonly allowed: boolean;
  readonly degraded: boolean;
};

const MIN_WINDOW_TTL_S = 60;
const DAY_WINDOW_TTL_S = 86_400;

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

function normalizeKeyPart(keyPart: string): string {
  return typeof keyPart === "string" && keyPart.length > 0
    ? keyPart
    : RATE_LIMIT_UNKNOWN_KEY_PART;
}

function buildKey(window: RateLimitWindow, keyPart: string): string {
  return `${prefixFor(window)}${normalizeKeyPart(keyPart)}`;
}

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
    return {
      window,
      limit: effectiveLimit,
      count: 0,
      allowed: true,
      degraded: true,
    };
  }
}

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
