import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import {
  REDIS_KEY_PREFIX_CLAIM_OK,
  REDIS_KEY_PREFIX_TOKEN,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getRedis } from "@/lib/db/redis";

/**
 * One-time link tokens for the Silent Bridge v2 claim flow.
 *
 * A link token is minted when the interstitial is served and verified exactly once by the
 * claim step. It is self-contained (payload + HMAC), so verification needs no database
 * lookup for the payload — only the single-use marker lives in Redis.
 *
 * Wire format: "<payloadB64>.<sigB64>", both base64url and unpadded.
 *  - payloadB64 = base64url(UTF-8 JSON {"jti","linkId","visitorKey","exp"})
 *  - sigB64     = base64url(HMAC-SHA256(LINK_TOKEN_SECRET, payloadB64))
 *
 * The HMAC is computed over the ENCODED segment, never over the raw JSON: verification
 * must not depend on re-serializing the payload byte-for-byte, because JSON key order,
 * whitespace and number formatting are not stable across producers.
 *
 * Nothing in this module logs the token, the payload segment, the signature or the
 * secret. Every error string is a constant.
 */

const MIN_TTL_SECONDS = 30;
const MAX_TTL_SECONDS = 600;

/** 16 random bytes -> 22 base64url characters. */
const JTI_BYTES = 16;

/** One base64url segment: the alphabet is exactly [A-Za-z0-9_-], never padded. */
const SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

export type MintedLinkToken = {
  readonly token: string; // opaque, URL-safe, single-use
  readonly jti: string; // random id, also the Redis key suffix
  readonly expiresAt: number; // Unix epoch SECONDS
  /**
   * False when Redis rejected the single-use marker write. The token itself is still
   * valid cryptographically, but it can never be consumed — callers must NOT serve a
   * token mode off an unstored token (nothing could prove single use).
   */
  readonly stored: boolean;
};

export type VerifiedLinkToken =
  | {
      readonly status: "ok";
      readonly linkId: string;
      readonly visitorKey: string;
      readonly jti: string;
      readonly expiresAt: number;
    }
  | {
      /**
       * The jti was consumed, but within `CLAIM_REPLAY_WINDOW_S` a successful claim on
       * this exact jti is still recorded. The caller may re-serve the SAME successful
       * response — it must NOT write funnel rows again.
       */
      readonly status: "replay";
      readonly linkId: string;
      readonly visitorKey: string;
      readonly jti: string;
      readonly expiresAt: number;
    }
  | {
      readonly status: "invalid";
      readonly reason: "malformed" | "bad_signature" | "expired" | "wrong_visitor";
    }
  | { readonly status: "consumed" } // valid signature but the jti was already used
  | { readonly status: "degraded" }; // Redis unreachable — caller decides the policy

type TokenPayload = {
  readonly jti: string;
  readonly linkId: string;
  readonly visitorKey: string;
  readonly exp: number;
};

function clampTtl(ttlSeconds: number): number {
  const floored = Number.isFinite(ttlSeconds) ? Math.floor(ttlSeconds) : MIN_TTL_SECONDS;
  return Math.min(MAX_TTL_SECONDS, Math.max(MIN_TTL_SECONDS, floored));
}

/**
 * Splits "<payloadB64>.<sigB64>" into its two segments. Pure: no crypto, no I/O. Returns
 * null for anything that is not exactly two non-empty base64url segments.
 */
function splitToken(token: string): { payloadB64: string; sigB64: string } | null {
  if (typeof token !== "string") {
    return null;
  }

  const parts = token.split(".");
  if (parts.length !== 2) {
    return null;
  }

  const [payloadB64, sigB64] = parts;
  if (
    payloadB64 === undefined ||
    sigB64 === undefined ||
    payloadB64.length === 0 ||
    sigB64.length === 0 ||
    !SEGMENT_PATTERN.test(payloadB64) ||
    !SEGMENT_PATTERN.test(sigB64)
  ) {
    return null;
  }

  return { payloadB64, sigB64 };
}

/**
 * The shape test alone, exposed so a caller can reject junk request bodies at zero cost
 * (no crypto, no Redis).
 */
export function isTokenShaped(token: string): boolean {
  return splitToken(token) !== null;
}

function signPayload(payloadB64: string): string {
  return createHmac("sha256", getEnv().LINK_TOKEN_SECRET).update(payloadB64).digest("base64url");
}

/** Constant-time comparison for two encoded segments. Length is checked first. */
function signaturesMatch(expected: string, presented: string): boolean {
  const expectedBytes = Buffer.from(expected, "utf8");
  const presentedBytes = Buffer.from(presented, "utf8");
  if (expectedBytes.length !== presentedBytes.length) {
    return false;
  }
  return timingSafeEqual(expectedBytes, presentedBytes);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

/** Decodes and validates a payload segment. Any deviation yields null (-> malformed). */
function decodePayload(payloadB64: string): TokenPayload | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const { jti, linkId, visitorKey, exp } = record;
    if (!isNonEmptyString(jti) || !isNonEmptyString(linkId) || !isNonEmptyString(visitorKey)) {
      return null;
    }
    if (typeof exp !== "number" || !Number.isSafeInteger(exp)) {
      return null;
    }

    return { jti, linkId, visitorKey, exp };
  } catch {
    return null;
  }
}

/**
 * Mints a one-time link token bound to `visitorKey` and stores its single-use marker.
 * Never throws on a Redis failure: the token is returned with `stored: false` instead.
 */
export async function mintLinkToken(
  linkId: string,
  visitorKey: string,
  ttlSeconds: number,
): Promise<MintedLinkToken> {
  const ttl = clampTtl(ttlSeconds);
  const jti = randomBytes(JTI_BYTES).toString("base64url");
  const expiresAt = Math.floor(Date.now() / 1000) + ttl;

  const payload: TokenPayload = { jti, linkId, visitorKey, exp: expiresAt };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sigB64 = signPayload(payloadB64);
  const token = `${payloadB64}.${sigB64}`;

  let stored = false;
  try {
    // No SET NX: the jti is 128 bits of randomness, so an existing key would mean a
    // collision that is cryptographically impossible rather than a race to guard.
    await getRedis().set(`${REDIS_KEY_PREFIX_TOKEN}${jti}`, payloadB64, "EX", ttl);
    stored = true;
  } catch {
    // Redis is unavailable. The caller must not claim an unstored token, so the flag —
    // not an exception — carries the failure.
    stored = false;
  }

  return { token, jti, expiresAt, stored };
}

/**
 * Verifies a one-time link token. The step ORDER below is a contract, not an accident:
 *
 * 1. Shape parse — cheapest possible rejection, runs before any crypto or I/O.
 * 2. Signature — before decoding the payload, so a forged token is never parsed as JSON
 *    and never reaches Redis.
 * 3. Payload decode — validation of the four primitive fields.
 * 4. Expiry — before the single-use lookup, so an expired token can never spend a jti
 *    that a fresh token of the same id might need (and never burns anything).
 * 5. Visitor binding — before the single-use lookup, so a leaked URL verified from
 *    another browser does not consume the real visitor's token.
 * 6. Single use — one atomic GETDEL remains the only mutating step. When GETDEL returns
 *    null, one extra read (EXISTS) classifies the result as replay versus consumed.
 * 7. Stored-value match — a jti reused for a different payload (or a torn write) is
 *    treated as a bad signature.
 *
 * A Redis exception at step 6 yields "degraded" WITHOUT consuming anything: the module
 * must never grant or burn a token when it cannot prove single use.
 */
export async function verifyLinkToken(
  token: string,
  presentedVisitorKey: string,
): Promise<VerifiedLinkToken> {
  // 1 — shape
  const segments = splitToken(token);
  if (segments === null) {
    return { status: "invalid", reason: "malformed" };
  }

  // 2 — signature
  if (!signaturesMatch(signPayload(segments.payloadB64), segments.sigB64)) {
    return { status: "invalid", reason: "bad_signature" };
  }

  // 3 — payload
  const payload = decodePayload(segments.payloadB64);
  if (payload === null) {
    return { status: "invalid", reason: "malformed" };
  }

  // 4 — expiry (never extended, never refreshed)
  if (payload.exp * 1000 <= Date.now()) {
    return { status: "invalid", reason: "expired" };
  }

  // 5 — visitor binding
  if (presentedVisitorKey !== payload.visitorKey) {
    return { status: "invalid", reason: "wrong_visitor" };
  }

  // 6 — single use. GETDEL is one round trip and atomic on Redis >= 6.2 (the deployment
  // runs 7.4.12 and ioredis 6.0.0 types it), so no Lua script is needed; nothing between
  // the read and the delete could let two concurrent verifies both win.
  let storedPayload: string | null;
  try {
    storedPayload = await getRedis().getdel(`${REDIS_KEY_PREFIX_TOKEN}${payload.jti}`);
  } catch {
    return { status: "degraded" };
  }

  if (storedPayload === null) {
    // D43: distinguish "used long ago" from "used seconds ago and the response was lost".
    // Same jti, same visitor (step 5 already proved binding), so a replay cannot cross
    // identities. A Redis failure here degrades to "consumed", never to "replay": granting
    // the replay without proof would turn a Redis outage into a replay oracle.
    let replayed = false;
    try {
      replayed = (await getRedis().exists(`${REDIS_KEY_PREFIX_CLAIM_OK}${payload.jti}`)) === 1;
    } catch {
      replayed = false;
    }

    if (replayed) {
      return {
        status: "replay",
        linkId: payload.linkId,
        visitorKey: payload.visitorKey,
        jti: payload.jti,
        expiresAt: payload.exp,
      };
    }

    return { status: "consumed" };
  }

  // 7 — the jti existed but for different content
  if (storedPayload !== segments.payloadB64) {
    return { status: "invalid", reason: "bad_signature" };
  }

  return {
    status: "ok",
    linkId: payload.linkId,
    visitorKey: payload.visitorKey,
    jti: payload.jti,
    expiresAt: payload.exp,
  };
}
