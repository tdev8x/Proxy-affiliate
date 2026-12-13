import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { writeAuditLog } from "@/lib/admin/audit";
import {
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getRedis } from "@/lib/db/redis";

/**
 * /admin/security — a LIVE gauge over the per-IP rate-limit counter families
 * (rl:ip:min:* and rl:ip:day:*), plus two bounded write operations (unblock one IP,
 * flush the IP counters). Design decision Q5: instant RAM data, no DB history.
 *
 * Why this exists: a rejected request writes no ClickLog (D39/11-B), so throttled bots are
 * invisible to the dashboard charts. These two Redis families are the only live signal of
 * throttling pressure. Nothing here ever touches a historical store.
 *
 * Three load-bearing rules, NOT to be "improved" here:
 *
 * 1. SCAN, never KEYS. The gauge is bounded: it collects at most MAX_GAUGE_KEYS keys across
 *    the two families and reports an honest `truncated` flag when the cap stopped the scan
 *    early. Only these two families are ever matched. rl:rej:* (no TTL — D44 rollup input),
 *    rl:login:*, rl:claim:reject:*, tok:*, tokc:*, settings:* and cfgver:counter are never
 *    read-modified or deleted by this module.
 *
 * 2. The raw IPv4 lives inside the Redis key (part "v4:<dotted-quad>"), so it must NEVER
 *    reach the browser, the RSC flight payload, an audit row or a toast. Display is masked
 *    (Q12) and the client only ever receives an OPAQUE token = HMAC of the key, never the key.
 *
 * 3. Boundary rule consistent with rate-limit.ts (`allowed = count <= limit`): here
 *    overLimit = count > limit (STRICTLY greater). At count === limit the visitor is still
 *    allowed, so it is NOT over-limit.
 */

export type SecurityWindow = "min" | "day";

export interface SecurityGaugeRow {
  readonly token: string; // 64 lowercase hex — opaque, never the raw key
  readonly masked: string; // Q12 masked label — never the raw IP
  readonly window: SecurityWindow;
  readonly count: number;
  readonly overLimit: boolean; // count > limit (strict)
}

export interface SecurityGauge {
  readonly rows: readonly SecurityGaugeRow[]; // sorted count DESC, then masked ASC, then window
  readonly totalKeys: number; // rows.length (<= MAX_GAUGE_KEYS)
  readonly truncated: boolean; // true if the key cap cut the scan short
  readonly degraded: boolean; // true on ANY Redis failure; never throws
}

export type SecurityActor = {
  readonly actorId: string | null;
  readonly actorEmail: string;
};

export const MAX_GAUGE_KEYS = 200;
export const MAX_FLUSH_KEYS = 200;

/** SCAN hint; mirrors rollup.ts's COUNT 500 pattern, sized to the 200-key cap. */
const SCAN_COUNT = 200;

/**
 * Safety bound on how many keys a single unblock scans before giving up. A token that is not
 * in the two IP families must return NOT_FOUND without scanning an unbounded keyspace.
 */
const UNBLOCK_SCAN_CAP = 1000;

/** AdminAuditLog.entityId is @db.VarChar(32); a 64-hex token is stored as a 32-char prefix. */
const AUDIT_ENTITY_ID_MAX = 32;

/** The ONLY two families this module ever scans. Order matters for pagination truncation. */
const IP_PREFIXES: readonly { readonly window: SecurityWindow; readonly prefix: string }[] = [
  { window: "min", prefix: REDIS_KEY_PREFIX_RATE_IP_MIN },
  { window: "day", prefix: REDIS_KEY_PREFIX_RATE_IP_DAY },
];

function prefixForWindow(window: SecurityWindow): string {
  return window === "day" ? REDIS_KEY_PREFIX_RATE_IP_DAY : REDIS_KEY_PREFIX_RATE_IP_MIN;
}

const V4_OCTET = /^(?:0|[1-9][0-9]{0,2})$/;

/**
 * Masks one key PART (the "v4:…" / "v6:…" / "unknown" unit) for display. Fail-safe: anything
 * that is not a recognized shape renders the literal "unknown", never the raw string — an
 * unrecognized part must never be echoed back to the browser.
 *
 * - "v4:" + a valid dotted quad -> first two octets + ".xxx.xxx" (203.0.113.7 -> 203.0.xxx.xxx)
 * - "v6:" + a non-empty remainder -> remainder + "::/64" (the part is already the /64 prefix)
 * - exactly "unknown" -> "unknown"
 * - anything else -> "unknown"
 */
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

/** Validates a dotted quad (4 octets, each integer 0..255, no extra characters) and masks it. */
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

/**
 * Opaque per-key token. Domain-separated HMAC-SHA256 of "security-unblock:" + key, signed
 * with the existing required admin secret (no new env key: owner-only surface, deliberate
 * reuse). The prefix prevents cross-protocol token reuse — a token minted here can never
 * collide with a session cookie signature or any other HMAC of the same secret.
 */
export function deriveKeyToken(key: string): string {
  return createHmac("sha256", getEnv().ADMIN_SESSION_SECRET)
    .update("security-unblock:" + key)
    .digest("hex");
}

/** Coerces a Redis value into a safe non-negative integer (mirror of rate-limit.ts toCount). */
function toCount(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

/**
 * SCANs both IP families with a cursor loop, collecting at most `max` keys total. Stops the
 * instant a (max+1)th key is seen and reports truncated=true — an HONEST cap, never a silent
 * drop. `COUNT 200` matches the existing rollup.ts discipline; `.keys(` is never used.
 */
async function collectIpKeys(
  redis: ReturnType<typeof getRedis>,
  max: number,
): Promise<{ entries: { key: string; window: SecurityWindow }[]; truncated: boolean }> {
  const entries: { key: string; window: SecurityWindow }[] = [];
  // SCAN may return the same key more than once across iterations (hash rehashing); dedupe so
  // the gauge/flush never act on or display a key twice.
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
          // A distinct key beyond the cap exists -> the scan was cut short.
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
  // Deterministic tiebreak order; the exact order of the two labels is not meaningful.
  return window === "day" ? 0 : 1;
}

/**
 * Reads the live gauge. Two SCAN passes (one per IP prefix) collect up to MAX_GAUGE_KEYS keys,
 * then ONE MGET reads every count. Never throws: any failure degrades to an empty gauge with
 * degraded=true so the page can render a warning instead of a 500.
 *
 * Limits are INJECTED by the caller (the page reads settings); this module never reads
 * settings, so the gauge cannot warm settings:* keys (keeps the _probe_d59_gate keyspace
 * pristine).
 */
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

/**
 * Unblocks exactly one IP counter, addressed ONLY by its opaque token. Re-derives each key's
 * token by SCANning the two IP families and compares with timingSafeEqual on equal-length
 * buffers. On a match: best-effort GET of the count (for the audit), UNLINK that single key,
 * then audit the masked label only (never the raw key or the full IP).
 *
 * A malformed token returns INVALID_TOKEN without touching Redis. A token that matches no
 * key returns NOT_FOUND. Any Redis failure returns DEGRADED. The two IP SCAN patterns are the
 * structural guarantee that no key outside these families can ever be unlinked.
 */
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
              // entityId is @db.VarChar(32); the 64-hex token does not fit. Store an opaque
              // 32-char prefix (still HMAC output — no raw key/IP leaks) so the audit row
              // persists. Declared as the one deviation from "entityId=token" in the report.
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

/**
 * Flushes up to MAX_FLUSH_KEYS IP counter keys across the two families in one UNLINK call.
 * Repeatable: if more keys remain, truncated=true and the operator presses again. Deletes
 * nothing (and audits nothing) when there is no IP key — an idempotent no-op. Redis failure
 * returns DEGRADED. The SCAN patterns structurally exclude every non-IP family.
 */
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
