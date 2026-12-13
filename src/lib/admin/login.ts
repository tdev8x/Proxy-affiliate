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


export type LoginOutcome =
  | { readonly status: "ok"; readonly setCookie: string; readonly lastEmailCookie: string }
  | { readonly status: "invalid_credentials" }
  | { readonly status: "locked"; readonly retryAfterSeconds: number }
  | { readonly status: "inactive" }
  | { readonly status: "degraded" };

const MAX_FAILED_ATTEMPTS = 5;
const LOCK_MINUTES = 15;

const IP_MIN_LIMIT = 10;

const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 128;

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+$/;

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
  const base = `${COOKIE_ADMIN_LAST_EMAIL}=${encodeURIComponent(email)}; Path=/; SameSite=Lax; Max-Age=${COOKIE_ADMIN_LAST_EMAIL_MAX_AGE_S}`;
  return base;
}

export async function attemptLogin(
  rawEmail: string,
  rawPassword: string,
  context: { readonly ipPart: string; readonly isProduction: boolean },
): Promise<LoginOutcome> {
  const email = normalizeEmail(rawEmail);
  if (email === null) {
    return { status: "invalid_credentials" };
  }

  if (
    typeof rawPassword !== "string" ||
    rawPassword.length === 0 ||
    rawPassword.length > MAX_PASSWORD_LENGTH
  ) {
    return { status: "invalid_credentials" };
  }

  const limiter = await consumeLoginRateLimit(context.ipPart, IP_MIN_LIMIT);
  if (limiter.degraded) {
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

  const user = await prisma.adminUser.findUnique({ where: { email } });

  if (user === null) {
    await bcrypt.compare(rawPassword, DUMMY_HASH);
    return { status: "invalid_credentials" };
  }

  if (!user.isActive) {
    return { status: "inactive" };
  }

  const now = new Date();
  if (user.lockedUntil !== null && user.lockedUntil > now) {
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 1000),
    );
    return { status: "locked", retryAfterSeconds };
  }

  const passwordOk = await bcrypt.compare(rawPassword, user.passwordHash);

  if (!passwordOk) {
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
    return { status: "invalid_credentials" };
  }

  await prisma.adminUser.update({
    where: { id: user.id },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: now },
  });

  let ver: number;
  try {
    ver = await readSessionGeneration(user.id);
  } catch {
    return { status: "degraded" };
  }

  const nowSeconds = Math.floor(now.getTime() / 1000);
  const value = signSession(
    { uid: user.id, role: user.role as AdminRoleValue, ver },
    nowSeconds,
  );
  const setCookie = serializeSessionCookie(value, context.isProduction);

  const lastEmailCookie = buildLastEmailCookie(email);

  return { status: "ok", setCookie, lastEmailCookie };
}
