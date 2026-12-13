import "server-only";

import { createHmac, randomBytes } from "node:crypto";

import { COOKIE_VISITOR_ID, COOKIE_VISITOR_MAX_AGE_S } from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";


const VISITOR_VALUE_BYTES = 32;
const VISITOR_VALUE_LENGTH = 43;
const VISITOR_VALUE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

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

      return trimmed.slice(separator + 1);
    }

    return null;
  } catch {
    return null;
  }
}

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

export function mintVisitorValue(): string {
  return randomBytes(VISITOR_VALUE_BYTES).toString("base64url");
}

export function deriveVisitorKey(rawValue: string): string {
  return createHmac("sha256", getEnv().VISITOR_COOKIE_SECRET)
    .update(rawValue)
    .digest("hex");
}

export function serializeVisitorCookie(rawValue: string, isProduction: boolean): string {
  const base = `${COOKIE_VISITOR_ID}=${rawValue}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${COOKIE_VISITOR_MAX_AGE_S}`;
  return isProduction ? `${base}; Secure` : base;
}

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
