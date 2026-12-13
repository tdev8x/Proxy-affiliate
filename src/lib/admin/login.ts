import "server-only";

import bcrypt from "bcryptjs";

import { consumeLoginRateLimit } from "@/lib/anti-spam/rate-limit";
import {
  COOKIE_ADMIN_LAST_EMAIL,
  COOKIE_ADMIN_LAST_EMAIL_MAX_AGE_S,
} from "@/lib/config/constants";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";
import {
  readSessionGeneration,
  serializeSessionCookie,
  signSession,
  type AdminRoleValue,
} from "@/lib/admin/session";

/**
 * Admin login: credential verification, IP + account lockout, and session minting.
 *
 * Fail-closed: an unreachable Redis denies. The IP rate limit degrades to degraded, and the
 * session-generation read throws on Postgres failure, which also degrades. Only the lockout
 * counter lives in Postgres and needs no Redis.
 *
 * Nothing here logs the password, the password hash, the cookie or the secret. The raw
 * credentials are never returned to the client; the outcome is a closed union.
 */

export type LoginOutcome =
  | { readonly status: "ok"; readonly setCookie: string; readonly lastEmailCookie: string }
  | { readonly status: "invalid_credentials" }
  | { readonly status: "locked"; readonly retryAfterSeconds: number }
  | { readonly status: "inactive" }
  | { readonly status: "degraded" };

/** 5 consecutive failures lock the account for 15 minutes. */
const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

/** Primary line of defence: cap login attempts per IP per minute. */
const IP_MIN_LIMIT = 10;

const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 128;

/** Minimal email shape: exactly one "@", non-empty local and domain, no whitespace. */
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

/**
 * A fixed bcrypt hash of a throwaway string. When the user is not found we still run one
 * comparison against this so the response time does not reveal account existence. It is
 * never a real credential and is never compared successfully.
 */
const DUMMY_HASH = "$2b$12$4x3BvWU6vNtKrnp/t.WbqORwZXCvrlk0btgHdANVwmi2mSM1/9HHG";

function normalizeEmail(rawEmail: string): string | null {
  if (typeof rawEmail !== "string") {
    return null;
  }
  const email = rawEmail.trim().toLowerCase();
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) {
    return null;
  }
  if (!EMAIL_SHAPE.test(email)) {
    return null;
  }
  return email;
}

function buildLastEmailCookie(email: string): string {
  // No HttpOnly, no secret: the client reads this to pre-fill the email field.
  const base = `${COOKIE_ADMIN_LAST_EMAIL}=${encodeURIComponent(email)}; Path=/; SameSite=Lax; Max-Age=${COOKIE_ADMIN_LAST_EMAIL_MAX_AGE_S}`;
  return base;
}

export async function attemptLogin(
  rawEmail: string,
  rawPassword: string,
  context: { readonly ipPart: string; readonly isProduction: boolean },
): Promise<LoginOutcome> {
  // 1 — normalize + validate email. Anything wrong is invalid_credentials; never reveal which.
  const email = normalizeEmail(rawEmail);
  if (email === null) {
    return { status: "invalid_credentials" };
  }

  // 2 — reject empty / oversized passwords before any expensive work.
  if (
    typeof rawPassword !== "string" ||
    rawPassword.length === 0 ||
    rawPassword.length > MAX_PASSWORD_LENGTH
  ) {
    return { status: "invalid_credentials" };
  }

  // 3 — IP rate limit FIRST (primary line of defence). The separate login counter family
  // prevents 12 anonymous clicks from consuming the OWNER's 10-attempt login budget and
  // locking the dashboard out for the rest of the minute (measured DoS).
  const limiter = await consumeLoginRateLimit(context.ipPart, IP_MIN_LIMIT);
  if (limiter.degraded) {
    // Cold-start: the client rejects commands issued before "ready". Give the socket one
    // bounded chance to come up before denying a healthy operator. Never retry more than
    // once: after ~750ms a real outage is the likelier cause and we must fail closed.
    const redis = getRedis();
    for (let i = 0; i < 15 && redis.status !== "ready"; i++) {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (redis.status !== "ready") {
      return { status: "degraded" };
    }
    const retried = await consumeLoginRateLimit(context.ipPart, IP_MIN_LIMIT);
    if (retried.degraded || !retried.allowed) {
      return retried.degraded
        ? { status: "degraded" }
        : { status: "locked", retryAfterSeconds: 60 };
    }
  } else if (!limiter.allowed) {
    return { status: "locked", retryAfterSeconds: 60 };
  }

  const prisma = getPrisma();

  // 4 — look up the user.
  const user = await prisma.adminUser.findUnique({ where: { email } });

  // 4a — unknown account: still spend a bcrypt comparison so timing is flat, then fail.
  if (user === null) {
    await bcrypt.compare(rawPassword, DUMMY_HASH);
    return { status: "invalid_credentials" };
  }

  // 5 — inactive accounts cannot log in (checked before the password so an inactive
  // account never reveals, via a different error, that its password was right).
  if (!user.isActive) {
    return { status: "inactive" };
  }

  // 6 — account lockout (Postgres, no Redis needed).
  const now = new Date();
  if (user.lockedUntil !== null && user.lockedUntil > now) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000),
    );
    return { status: "locked", retryAfterSeconds };
  }

  // 7 — verify the password.
  const passwordOk = await bcrypt.compare(rawPassword, user.passwordHash);

  if (!passwordOk) {
    // 8 — record the failure in one update; on the 5th, set the lock and RESET the counter
    // to 0 so that after the lock expires the user starts with a clean 5 attempts.
    // Leaving the counter at 5 would mean one typo re-locks them for another 15 minutes.
    const nextCount = user.failedLoginCount + 1;
    if (nextCount >= MAX_FAILED_ATTEMPTS) {
      await prisma.adminUser.update({
        where: { id: user.id },
        data: {
          failedLoginCount: 0,
          lockedUntil: new Date(now.getTime() + LOCK_MINUTES * 60 * 1000),
        },
      });
    } else {
      await prisma.adminUser.update({
        where: { id: user.id },
        data: { failedLoginCount: nextCount },
      });
    }
    // Do NOT say "locked now": that confirms the account exists. Same generic failure.
    return { status: "invalid_credentials" };
  }

  // 9 — success: clear the lockout bookkeeping and stamp lastLoginAt.
  await prisma.adminUser.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
  });

  // 10 — read the session generation. If this throws, DENY: a cookie minted at the wrong
  // generation is either dead on arrival or unrevocable.
  let ver: number;
  try {
    ver = await readSessionGeneration(user.id);
  } catch {
    return { status: "degraded" };
  }

  // 11 — mint the session cookie.
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const value = signSession(
    { uid: user.id, role: user.role as AdminRoleValue, ver },
    nowSeconds,
  );
  const setCookie = serializeSessionCookie(value, context.isProduction);

  // 12 — build the non-secret last-email cookie.
  const lastEmailCookie = buildLastEmailCookie(email);

  return { status: "ok", setCookie, lastEmailCookie };
}
