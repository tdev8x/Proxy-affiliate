import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import {
  REDIS_KEY_PREFIX_CLAIM_OK,
  REDIS_KEY_PREFIX_TOKEN,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getRedis } from "@/lib/db/redis";


const MIN_TTL_SECONDS = 30;
const MAX_TTL_SECONDS = 600;

const JTI_BYTES = 16;

const SEGMENT_PATTERN = /^[A-Za-z0-9_-]+$/;

export type MintedLinkToken = {
  readonly token: string;
  readonly jti: string;
  readonly expiresAt: number;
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
  | { readonly status: "consumed" }
  | { readonly status: "degraded" };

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

export function isTokenShaped(token: string): boolean {
  return splitToken(token) !== null;
}

function signPayload(payloadB64: string): string {
  return createHmac("sha256", getEnv().LINK_TOKEN_SECRET).update(payloadB64).digest("base64url");
}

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
    await getRedis().set(`${REDIS_KEY_PREFIX_TOKEN}${jti}`, payloadB64, "EX", ttl);
    stored = true;
  } catch {
    stored = false;
  }

  return { token, jti, expiresAt, stored };
}

export async function verifyLinkToken(
  token: string,
  presentedVisitorKey: string,
): Promise<VerifiedLinkToken> {
  const segments = splitToken(token);
  if (segments === null) {
    return { status: "invalid", reason: "malformed" };
  }

  if (!signaturesMatch(signPayload(segments.payloadB64), segments.sigB64)) {
    return { status: "invalid", reason: "bad_signature" };
  }

  const payload = decodePayload(segments.payloadB64);
  if (payload === null) {
    return { status: "invalid", reason: "malformed" };
  }

  if (payload.exp * 1000 <= Date.now()) {
    return { status: "invalid", reason: "expired" };
  }

  if (presentedVisitorKey !== payload.visitorKey) {
    return { status: "invalid", reason: "wrong_visitor" };
  }

  let storedPayload: string | null;
  try {
    storedPayload = await getRedis().getdel(`${REDIS_KEY_PREFIX_TOKEN}${payload.jti}`);
  } catch {
    return { status: "degraded" };
  }

  if (storedPayload === null) {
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
