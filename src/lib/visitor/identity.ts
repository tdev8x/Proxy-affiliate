import "server-only";

import { createHmac, randomBytes } from "node:crypto";

import { COOKIE_VISITOR_ID, COOKIE_VISITOR_MAX_AGE_S } from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";

/**
 * Anonymous visitor identity for the public /r/[slug] route.
 *
 * Nothing here touches Postgres, Redis, the clock or the filesystem: the only external
 * input is the raw Cookie header and the only external setting is VISITOR_COOKIE_SECRET
 * (read through getEnv, never directly from the environment). The raw cookie value is used ONLY as
 * HMAC input and as the Set-Cookie payload — it is never persisted, returned in a body or
 * logged. Everything downstream works with deriveVisitorKey(raw), a lowercase hex digest.
 */

/** 32 random bytes, base64url encoded without padding -> exactly 43 characters. */
const VISITOR_VALUE_BYTES = 32;
const VISITOR_VALUE_LENGTH = 43;
const VISITOR_VALUE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

/**
 * Reads the `aff_vid` cookie out of a raw Cookie header. Total by construction: a null or
 * malformed / oversized header never throws, it simply yields null. When the header carries
 * the name more than once the FIRST occurrence wins (RFC 6265 §5.4 ordering), so the result
 * is deterministic for a given header.
 */
export function parseVisitorCookie(cookieHeader: string | null): string | null {
  if (cookieHeader === null || cookieHeader.length === 0) {
    return null;
  }

  try {
    for (const pair of cookieHeader.split(";")) {
      const trimmed = pair.trim();
      if (trimmed.length === 0) {
        continue;
      }

      const separator = trimmed.indexOf("=");
      if (separator === -1) {
        continue;
      }

      if (trimmed.slice(0, separator).trim() !== COOKIE_VISITOR_ID) {
        continue;
      }

      // The value is everything after the FIRST "=" — base64url never contains "=".
      return trimmed.slice(separator + 1);
    }

    return null;
  } catch {
    // Defensive only: String#split on an already-materialised string cannot realistically
    // throw, but a malformed header must never escape this function as an exception.
    return null;
  }
}

/**
 * True only for the canonical encoding of 32 random bytes: exactly 43 base64url characters
 * that decode to 32 bytes and re-encode identically. The round-trip check rejects the
 * length-valid-but-non-canonical tail characters that a lenient decoder would accept.
 */
export function isWellFormedVisitorValue(value: string): boolean {
  if (
    typeof value !== "string" ||
    value.length !== VISITOR_VALUE_LENGTH ||
    !VISITOR_VALUE_PATTERN.test(value)
  ) {
    return false;
  }

  try {
    const bytes = Buffer.from(value, "base64url");
    return (
      bytes.length === VISITOR_VALUE_BYTES && bytes.toString("base64url") === value
    );
  } catch {
    return false;
  }
}

/** Mints a fresh raw cookie value: 32 cryptographically random bytes, base64url, unpadded. */
export function mintVisitorValue(): string {
  return randomBytes(VISITOR_VALUE_BYTES).toString("base64url");
}

/**
 * HMAC-SHA256 of the raw cookie value keyed by VISITOR_COOKIE_SECRET, lowercase hex. This is
 * the only visitor identifier that may be stored or compared; the raw value never leaves
 * the request that owned it.
 */
export function deriveVisitorKey(rawValue: string): string {
  return createHmac("sha256", getEnv().VISITOR_COOKIE_SECRET)
    .update(rawValue)
    .digest("hex");
}

/**
 * Builds the Set-Cookie header value. `Secure` is appended only in production so the cookie
 * still travels over plain HTTP in local development.
 */
export function serializeVisitorCookie(rawValue: string, isProduction: boolean): string {
  const base = `${COOKIE_VISITOR_ID}=${rawValue}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_VISITOR_MAX_AGE_S}`;
  return isProduction ? `${base}; Secure` : base;
}

/**
 * Resolves the identity for one gated request. A well-formed existing cookie is reused
 * (setCookie = null); anything else mints a new value and returns the Set-Cookie string to
 * attach to the response. Pure: no IO, no Prisma, no Redis.
 */
export function resolveVisitor(
  cookieHeader: string | null,
  isProduction: boolean,
): { visitorKey: string; setCookie: string | null } {
  const existing = parseVisitorCookie(cookieHeader);
  if (existing !== null && isWellFormedVisitorValue(existing)) {
    return { visitorKey: deriveVisitorKey(existing), setCookie: null };
  }

  const minted = mintVisitorValue();
  return {
    visitorKey: deriveVisitorKey(minted),
    setCookie: serializeVisitorCookie(minted, isProduction),
  };
}
