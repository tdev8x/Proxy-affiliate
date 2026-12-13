import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { COOKIE_ADMIN_MAX_AGE_S, COOKIE_ADMIN_SESSION } from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";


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
  | { readonly status: "revoked" }
  | { readonly status: "degraded" };

const SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

export const SESSION_COOKIE_ATTRIBUTES = "HttpOnly; SameSite=Lax; Path=/";

function signPayload(payloadB64: string): string {
  return createHmac("sha256", getEnv().ADMIN_SESSION_SECRET)
    .update(payloadB64)
    .digest("base64url");
}

function signaturesMatch(expected: string, presented: string): boolean {
  const expectedBytes = Buffer.from(expected, "utf8");
  const presentedBytes = Buffer.from(presented, "utf8");
  if (expectedBytes.length !== presentedBytes.length) {
    return false;
  }
  return timingSafeEqual(expectedBytes, presentedBytes);
}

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

export async function verifySessionCookie(
  rawCookieValue: string | null,
): Promise<SessionVerifyResult> {
  if (rawCookieValue === null || rawCookieValue.length === 0) {
    return { status: "absent" };
  }

  const segments = splitCookie(rawCookieValue);
  if (segments === null) {
    return { status: "invalid", reason: "malformed" };
  }

  if (!signaturesMatch(signPayload(segments.payloadB64), segments.sigB64)) {
    return { status: "invalid", reason: "bad_signature" };
  }

  const session = decodePayload(segments.payloadB64);
  if (session === null) {
    return { status: "invalid", reason: "malformed" };
  }

  if (session.exp * 1000 <= Date.now()) {
    return { status: "invalid", reason: "expired" };
  }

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

  if (session.ver < currentVer) {
    return { status: "revoked" };
  }

  return { status: "ok", session };
}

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

export function serializeSessionCookie(value: string, isProduction: boolean): string {
  const base = `${COOKIE_ADMIN_SESSION}=${value}; ${SESSION_COOKIE_ATTRIBUTES}; Max-Age=${COOKIE_ADMIN_MAX_AGE_S}`;
  return isProduction ? `${base}; Secure` : base;
}
