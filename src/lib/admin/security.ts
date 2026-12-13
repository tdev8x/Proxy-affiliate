import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { writeAuditLog } from "@/lib/admin/audit";
import {
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getRedis } from "@/lib/db/redis";


export type SecurityWindow = "min" | "day";

export interface SecurityGaugeRow {
  readonly token: string;
  readonly masked: string;
  readonly window: SecurityWindow;
  readonly count: number;
  readonly overLimit: boolean;
}

export interface SecurityGauge {
  readonly rows: readonly SecurityGaugeRow[];
  readonly totalKeys: number;
  readonly truncated: boolean;
  readonly degraded: boolean;
}

export type SecurityActor = {
  readonly actorId: string | null;
  readonly actorEmail: string;
};

export const MAX_GAUGE_KEYS = 200;
export const MAX_FLUSH_KEYS = 200;

const SCAN_COUNT = 200;

const UNBLOCK_SCAN_CAP = 1000;

const AUDIT_ENTITY_ID_MAX = 32;

const IP_PREFIXES: readonly { readonly window: SecurityWindow; readonly prefix: string }[] = [
  { window: "min", prefix: REDIS_KEY_PREFIX_RATE_IP_MIN },
  { window: "day", prefix: REDIS_KEY_PREFIX_RATE_IP_DAY },
];

function prefixForWindow(window: SecurityWindow): string {
  return window === "day" ? REDIS_KEY_PREFIX_RATE_IP_DAY : REDIS_KEY_PREFIX_RATE_IP_MIN;
}

const V4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;

export function maskIpPart(part: string): string {
  if (part === "unknown") {
    return "unknown";
  }
  if (part.startsWith("v4:")) {
    return maskV4(part.slice(3));
  }
  if (part.startsWith("v6:")) {
    const rest = part.slice(3);
    return rest.length > 0 ? `${rest}::/64` : "unknown";
  }
  return "unknown";
}

function maskV4(tail: string): string {
  const octets = tail.split(".");
  if (octets.length !== 4) {
    return "unknown";
  }
  for (const octet of octets) {
    if (!V4_OCTET.test(octet) || Number.parseInt(octet, 10) > 255) {
      return "unknown";
    }
  }
  return `${octets[0]}.${octets[1]}.xxx.xxx`;
}

export function deriveKeyToken(key: string): string {
  return createHmac("sha256", getEnv().ADMIN_SESSION_SECRET)
    .update("security-unblock:" + key)
    .digest("hex");
}

function toCount(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

async function collectIpKeys(
  redis: ReturnType<typeof getRedis>,
  max: number,
): Promise<{ entries: { key: string; window: SecurityWindow }[]; truncated: boolean }> {
  const entries: { key: string; window: SecurityWindow }[] = [];
  const seen = new Set<string>();
  let truncated = false;

  outer: for (const { window, prefix } of IP_PREFIXES) {
    let cursor = "0";
    do {
      const [next, batch] = await redis.scan(cursor, "MATCH", prefix + "*", "COUNT", SCAN_COUNT);
      cursor = next;
      for (const key of batch) {
        if (seen.has(key)) {
          continue;
        }
        if (entries.length >= max) {
          truncated = true;
          break outer;
        }
        seen.add(key);
        entries.push({ key, window });
      }
    } while (cursor !== "0");
  }

  return { entries, truncated };
}

function windowRank(window: SecurityWindow): number {
  return window === "day" ? 0 : 1;
}

export async function getSecurityGauge(limits: {
  min: number;
  day: number;
}): Promise<SecurityGauge> {
  try {
    const redis = getRedis();
    const { entries, truncated } = await collectIpKeys(redis, MAX_GAUGE_KEYS);

    let raws: (string | null)[] = [];
    if (entries.length > 0) {
      raws = await redis.mget(...entries.map((entry) => entry.key));
    }

    const rows: SecurityGaugeRow[] = entries.map((entry, index) => {
      const count = toCount(raws[index]);
      const part = entry.key.slice(prefixForWindow(entry.window).length);
      return {
        token: deriveKeyToken(entry.key),
        masked: maskIpPart(part),
        window: entry.window,
        count,
        overLimit: count > limits[entry.window],
      };
    });

    rows.sort(
      (left, right) =>
        right.count - left.count ||
        left.masked.localeCompare(right.masked) ||
        windowRank(left.window) - windowRank(right.window),
    );

    return {
      rows,
      totalKeys: rows.length,
      truncated,
      degraded: false,
    };
  } catch {
    return { rows: [], totalKeys: 0, truncated: false, degraded: true };
  }
}

const TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export async function unblockByToken(
  actor: SecurityActor,
  token: string,
): Promise<
  | { ok: true; masked: string; window: SecurityWindow }
  | { ok: false; reason: "INVALID_TOKEN" | "NOT_FOUND" | "DEGRADED" }
> {
  if (!TOKEN_PATTERN.test(token)) {
    return { ok: false, reason: "INVALID_TOKEN" };
  }

  try {
    const redis = getRedis();
    const tokenBytes = Buffer.from(token, "hex");
    let scanned = 0;

    for (const { window, prefix } of IP_PREFIXES) {
      let cursor = "0";
      do {
        const [next, batch] = await redis.scan(cursor, "MATCH", prefix + "*", "COUNT", SCAN_COUNT);
        cursor = next;
        for (const key of batch) {
          scanned += 1;
          if (scanned > UNBLOCK_SCAN_CAP) {
            return { ok: false, reason: "NOT_FOUND" };
          }
          const candidate = Buffer.from(deriveKeyToken(key), "hex");
          if (candidate.length === tokenBytes.length && timingSafeEqual(candidate, tokenBytes)) {
            const count = toCount(await redis.get(key));
            const part = key.slice(prefix.length);
            const masked = maskIpPart(part);
            await redis.unlink(key);
            await writeAuditLog({
              actorId: actor.actorId,
              actorEmail: actor.actorEmail,
              action: "security.unblock",
              entityType: "RateLimitCounter",
              entityId: token.slice(0, AUDIT_ENTITY_ID_MAX),
              before: { masked, window, count },
              after: null,
            });
            return { ok: true, masked, window };
          }
        }
      } while (cursor !== "0");
    }

    return { ok: false, reason: "NOT_FOUND" };
  } catch {
    return { ok: false, reason: "DEGRADED" };
  }
}

export async function flushIpCounters(actor: SecurityActor): Promise<
  | { ok: true; deleted: number; truncated: boolean }
  | { ok: false; reason: "DEGRADED" }
> {
  try {
    const redis = getRedis();
    const { entries, truncated } = await collectIpKeys(redis, MAX_FLUSH_KEYS);
    const keys = entries.map((entry) => entry.key);

    let deleted = 0;
    if (keys.length > 0) {
      deleted = await redis.unlink(...keys);
    }

    if (deleted > 0) {
      await writeAuditLog({
        actorId: actor.actorId,
        actorEmail: actor.actorEmail,
        action: "security.flush",
        entityType: "RateLimitCounter",
        entityId: null,
        before: { deleted, truncated },
        after: null,
      });
    }

    return { ok: true, deleted, truncated };
  } catch {
    return { ok: false, reason: "DEGRADED" };
  }
}
