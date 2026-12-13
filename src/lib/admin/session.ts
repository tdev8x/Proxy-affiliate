import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { COOKIE_ADMIN_MAX_AGE_S, COOKIE_ADMIN_SESSION } from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";

/**
 * Admin session cookie: a self-contained, HMAC-signed payload plus a Postgres-backed session
 * generation that makes revocation possible without server-side session storage.
 *
 * Wire format: "<payloadB64>.<sigB64>", both base64url and unpadded.
 *  - payloadB64 = base64url(UTF-8 JSON {"uid","role","ver","iat","exp"})
 *  - sigB64     = base64url(HMAC-SHA256(ADMIN_SESSION_SECRET, payloadB64))
 *
 * The HMAC is computed over the ENCODED segment, never over the raw JSON, for the same
 * reason as the link token: verification must not depend on re-serializing the payload
 * byte-for-byte, since JSON key order, whitespace and number formatting are not stable
 * across producers.
 *
 * Revocation: the integer column on AdminUser (session generation) is the current value.
 * A cookie carries the generation it was minted at; when that number is behind the stored
 * one the session is treated as revoked. Increment that column and every prior cookie for
 * the user dies on its next verify, with no session rows to clean up.
 *
 * History: the generation used to live in Redis under a TTL-less per-user key. Redis runs
 * allkeys-lru, so that key could be evicted; the generation would then read as 0 and a
 * cookie already revoked by logout would come back to life. Superseded by N1: the
 * generation now lives next to the identity it protects, in Postgres.
 *
 * Fail-closed: ANY Postgres failure during verify yields "degraded", which the caller MUST
 * treat as a denial. A cookie we cannot check the generation of might be revoked, so it
 * is never accepted on faith.
 *
 * Nothing in this module logs the cookie value, the payload segment, the signature or the
 * secret. Every error/status string is a constant.
 */

export type AdminRoleValue = "OWNER" | "OPERATOR";

export type AdminSession = {
  readonly uid: string;
  readonly role: AdminRoleValue;
  readonly ver: number;
  readonly iat: number;
  readonly exp: number;
};

export type SessionVerifyResult =
  | { readonly status: "ok"; readonly session: AdminSession }
  | { readonly status: "absent" }
  | { readonly status: "invalid"; readonly reason: "malformed" | "bad_signature" | "expired" }
  | { readonly status: "revoked" } // ver is behind the stored generation
  | { readonly status: "degraded" }; // Postgres unreachable -> caller must DENY

/** One base64url segment: the alphabet is exactly [A-Za-z0-9_-], never padded. */
const SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

/**
 * Cookie attributes shared by the session cookie and its cleared form. HttpOnly keeps the
 * token out of reach of script; SameSite=Lax allows the top-level GET to /admin while
 * still refusing cross-site POSTs; Path=/ scopes it to the whole site.
 */
export const SESSION_COOKIE_ATTRIBUTES = "HttpOnly; SameSite=Lax; Path=/";

function signPayload(payloadB64: string): string {
  return createHmac("sha256", getEnv().ADMIN_SESSION_SECRET)
    .update(payloadB64)
    .digest("base64url");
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

/**
 * Splits "<payloadB64>.<sigB64>" into its two segments. Pure: no crypto, no I/O. Returns
 * null for anything that is not exactly two non-empty base64url segments.
 */
function splitCookie(rawCookieValue: string): { payloadB64: string; sigB64: string } | null {
  const parts = rawCookieValue.split(".");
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

const ROLES: readonly AdminRoleValue[] = ["OWNER", "OPERATOR"];

function isAdminRole(value: unknown): value is AdminRoleValue {
  return typeof value === "string" && (ROLES as readonly string[]).includes(value);
}

/**
 * Mints a signed session cookie value. Pure (no I/O, no clock): the caller passes the
 * "now" in Unix seconds so the probe can construct expired fixtures deterministically.
 * exp is always nowSeconds + COOKIE_ADMIN_MAX_AGE_S — sessions are never extended in
 * place; the user re-logs in.
 */
export function signSession(
  payload: Omit<AdminSession, "iat" | "exp">,
  nowSeconds: number,
): string {
  const iat = nowSeconds;
  const exp = nowSeconds + COOKIE_ADMIN_MAX_AGE_S;
  const body: AdminSession = {
    uid: payload.uid,
    role: payload.role,
    ver: payload.ver,
    iat,
    exp,
  };
  const payloadB64 = Buffer.from(JSON.stringify(body), "utf8").toString("base64url");
  const sigB64 = signPayload(payloadB64);
  return `${payloadB64}.${sigB64}`;
}

/**
 * Verifies a raw `aff_sess` cookie value. The step ORDER below is a contract, not an
 * accident:
 *
 * 1. Absent for null / empty.
 * 2. Shape parse (two non-empty base64url segments) -> malformed.
 * 3. Signature — BEFORE decoding the payload, so a forged cookie is never parsed as JSON.
 * 4. Payload decode + field validation -> malformed.
 * 5. Expiry — checked before any I/O; a cookie past exp is never refreshed.
 * 6. Session generation read — a throw yields "degraded", never a silent "ok".
 * 7. Generation comparison — ver behind the stored value means revoked.
 */
export async function verifySessionCookie(
  rawCookieValue: string | null,
): Promise<SessionVerifyResult> {
  // 1 — absent
  if (rawCookieValue === null || rawCookieValue.length === 0) {
    return { status: "absent" };
  }

  // 2 — shape
  const segments = splitCookie(rawCookieValue);
  if (segments === null) {
    return { status: "invalid", reason: "malformed" };
  }

  // 3 — signature, before any payload parsing
  if (!signaturesMatch(signPayload(segments.payloadB64), segments.sigB64)) {
    return { status: "invalid", reason: "bad_signature" };
  }

  // 4 — payload decode + field validation
  const session = decodePayload(segments.payloadB64);
  if (session === null) {
    return { status: "invalid", reason: "malformed" };
  }

  // 5 — expiry (never extended, never refreshed)
  if (session.exp * 1000 <= Date.now()) {
    return { status: "invalid", reason: "expired" };
  }

  // 6 — session generation, now a Postgres column. A Prisma throw is degraded and must
  // not fall through to "ok"; a missing user row is "revoked" (stronger than the old
  // Redis behaviour, where a deleted user with no key verified as generation 0 = valid).
  let currentVer: number;
  try {
    const row = await getPrisma().adminUser.findUnique({
      where: { id: session.uid },
      select: { sessionGeneration: true },
    });
    if (row === null) {
      return { status: "revoked" };
    }
    currentVer = row.sessionGeneration;
  } catch {
    return { status: "degraded" };
  }

  // 7 — generation comparison
  if (session.ver < currentVer) {
    return { status: "revoked" };
  }

  return { status: "ok", session };
}

/**
 * Decodes and validates the payload segment. Any deviation yields null (-> malformed).
 *
 * Defined AFTER verifySessionCookie on purpose: this keeps JSON.parse textually after the
 * signature check, so a reader (and the probe) can confirm a forged cookie is never parsed.
 *
 * role is validated against the literal set, never cast: a forged role is a privilege
 * escalation, so an unknown role is rejected as malformed rather than trusted.
 */
function decodePayload(payloadB64: string): AdminSession | null {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return null;
    }

    const record = parsed as Record<string, unknown>;
    const { uid, role, ver, iat, exp } = record;
    if (typeof uid !== "string" || uid.length === 0) {
      return null;
    }
    if (!isAdminRole(role)) {
      return null;
    }
    if (
      typeof ver !== "number" ||
      !Number.isSafeInteger(ver) ||
      typeof iat !== "number" ||
      !Number.isSafeInteger(iat) ||
      typeof exp !== "number" ||
      !Number.isSafeInteger(exp)
    ) {
      return null;
    }

    return { uid, role, ver, iat, exp };
  } catch {
    return null;
  }
}

/**
 * Revokes every outstanding session for a user by incrementing the stored generation.
 * Returns false on a Postgres failure so the caller still clears the cookie; a missing
 * user row (P2025) also yields false, which is correct — there is nothing to revoke.
 *
 * The increment happens before the caller clears the cookie: a failed increment must be
 * visible (false) so the caller can log/handle it, but a successful increment guarantees
 * any cookie still in the browser is dead on its next verify — there is no
 * detached-but-valid window.
 */
export async function revokeAllSessions(uid: string): Promise<boolean> {
  try {
    await getPrisma().adminUser.update({
      where: { id: uid },
      data: { sessionGeneration: { increment: 1 } },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads the current session generation for a user.
 *
 * THROWS when the user row is missing or on any Postgres failure — it never returns a
 * wrong value. A login for a row that vanished between authentication and this read must
 * deny, so a missing row is not a usable answer here; login already catches the throw and
 * degrades.
 */
export async function readSessionGeneration(uid: string): Promise<number> {
  const row = await getPrisma().adminUser.findUnique({
    where: { id: uid },
    select: { sessionGeneration: true },
  });
  if (row === null) {
    throw new Error("session generation owner not found");
  }
  return row.sessionGeneration;
}

/** Builds the Set-Cookie header value. Secure is appended only in production. */
export function serializeSessionCookie(value: string, isProduction: boolean): string {
  const base = `${COOKIE_ADMIN_SESSION}=${value}; ${SESSION_COOKIE_ATTRIBUTES}; Max-Age=${COOKIE_ADMIN_MAX_AGE_S}`;
  return isProduction ? `${base}; Secure` : base;
}
