import "server-only";

import { createHmac, createHash } from "node:crypto";

import { ClickStage, type LinkRole, type ProviderType, RejectReason } from "@prisma/client";

import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";

/**
 * The ClickLog write path: the /r/[slug] serve endpoint's REQUEST-stage writer, the
 * claim-stage writer for Silent Bridge v2, plus the visitor click accounting that keeps
 * VisitorSession.recentLinkIds a most-recent-first dedup ring.
 *
 * recordClickLog remains the REQUEST-only writer for the serve path (stage=REQUEST,
 * isValid=true, rejectReason=NONE, hard-coded). recordClaimEvent serves the claim-stage
 * writers: the two valid stages (LANDING_VIEW, REDIRECT) and the rejected REDIRECT rows —
 * it is the only place whose stage/isValid/rejectReason come from the caller.
 *
 * Two rules govern every function here:
 *  - Privacy: the raw IP never reaches Postgres. ipHash is an HMAC-SHA256 KEYED by
 *    VISITOR_COOKIE_SECRET — the same key source as deriveVisitorKey — because unkeyed
 *    hashing of IPv4 space is trivially brute-forceable. userAgentHash is plain SHA-256
 *    (its input is high-entropy), and countryCode is the coarse cf-ipcountry value or null.
 *  - Best effort: every function is never-throwing. A failure resolves to false/null so the
 *    caller's HTTP response is byte-identical whether storage succeeded or not.
 *
 * visitorSessionId resolution choice: touchVisitorSession (src/lib/visitor/session.ts)
 * already upserts the row and now returns { id, recentLinkIds } | null, so the serve path
 * reuses that id here instead of paying a second lookup. When the touch failed (or the row
 * could not be resolved) the id is null — ClickLog.visitorSessionId is nullable for exactly
 * this reason. recordVisitorClick does its own read-then-upsert because Prisma cannot prepend
 * to an array atomically; the small race window is acceptable for anonymous bookkeeping.
 */

/** HMAC-SHA256(rawIp) keyed by VISITOR_COOKIE_SECRET, lowercase hex. */
export function hashIp(rawIp: string): string {
  return createHmac("sha256", getEnv().VISITOR_COOKIE_SECRET).update(rawIp).digest("hex");
}

/** SHA-256(ua) lowercase hex, or null when the UA is blank. */
export function hashUserAgent(ua: string): string | null {
  if (ua.trim().length === 0) {
    return null;
  }
  return createHash("sha256").update(ua).digest("hex");
}

export type RecordClickLogInput = {
  readonly campaignId: string;
  readonly linkId: string;
  readonly visitorSessionId: string | null;
  readonly ip: string;
  readonly userAgent: string;
  readonly country: string;
  readonly platform: ProviderType;
  readonly linkRole: LinkRole;
};

/**
 * Writes ONE ClickLog row for a successfully served interstitial click
 * (stage=REQUEST, isValid=true, rejectReason=NONE). Never throws; false on any failure.
 */
export async function recordClickLog(input: RecordClickLogInput): Promise<boolean> {
  try {
    const countryCode = input.country.trim().length === 0 ? null : input.country;
    await getPrisma().clickLog.create({
      data: {
        campaignId: input.campaignId,
        linkId: input.linkId,
        visitorSessionId: input.visitorSessionId,
        stage: ClickStage.REQUEST,
        isValid: true,
        rejectReason: RejectReason.NONE,
        platform: input.platform,
        linkRole: input.linkRole,
        ipHash: hashIp(input.ip),
        userAgentHash: hashUserAgent(input.userAgent),
        countryCode,
      },
    });
    return true;
  } catch {
    return false;
  }
}

export type RecordClaimEventInput = {
  readonly stage: ClickStage;
  readonly isValid: boolean;
  readonly rejectReason: RejectReason;
  readonly linkId: string | null;
  readonly campaignId: string | null;
  readonly visitorSessionId: string | null;
  readonly platform: ProviderType | null;
  readonly linkRole: LinkRole | null;
  readonly ip: string;
  readonly userAgent: string;
  readonly country: string;
};

/**
 * Writes ONE ClickLog row for a Silent Bridge v2 claim-stage event. Unlike recordClickLog
 * the stage/isValid/rejectReason are supplied by the caller, because the claim surface
 * records both the valid pair (LANDING_VIEW then REDIRECT) and the rejected REDIRECT rows.
 * Every nullable relation stays null when the caller passes null (a claim row for an
 * untrusted token has no link, no campaign, no session and no platform). Privacy helpers
 * are the same as the serve path, so raw IP and UA never reach Postgres. Never throws;
 * false on any failure.
 */
export async function recordClaimEvent(input: RecordClaimEventInput): Promise<boolean> {
  try {
    const countryCode = input.country.trim().length === 0 ? null : input.country;
    await getPrisma().clickLog.create({
      data: {
        campaignId: input.campaignId,
        linkId: input.linkId,
        visitorSessionId: input.visitorSessionId,
        stage: input.stage,
        isValid: input.isValid,
        rejectReason: input.rejectReason,
        platform: input.platform,
        linkRole: input.linkRole,
        ipHash: hashIp(input.ip),
        userAgentHash: hashUserAgent(input.userAgent),
        countryCode,
      },
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Advances one visitor's click accounting and dedup ring: clickCount + 1 and
 * recentLinkIds = [linkId, ...previous minus linkId].slice(0, dedupSize).
 *
 * Reads recentLinkIds first (Prisma cannot prepend atomically) and then upserts, so the
 * create branch also covers the case where touchVisitorSession failed earlier in the
 * request and no row exists. dedupSize is used as-is: the registry schema clamps it 1..50.
 * Never throws; false on any failure.
 */
export async function recordVisitorClick(
  visitorKey: string,
  linkId: string,
  dedupSize: number,
  now: Date,
): Promise<boolean> {
  try {
    const prisma = getPrisma();
    const existing = await prisma.visitorSession.findUnique({
      where: { visitorKey },
      select: { recentLinkIds: true },
    });
    const previous = existing?.recentLinkIds ?? [];
    const nextRecent = [linkId, ...previous.filter((id) => id !== linkId)].slice(0, dedupSize);

    await prisma.visitorSession.upsert({
      where: { visitorKey },
      create: {
        visitorKey,
        clickCount: 1,
        recentLinkIds: [linkId],
        firstSeenAt: now,
        lastSeenAt: now,
      },
      update: {
        clickCount: { increment: 1 },
        lastSeenAt: now,
        recentLinkIds: nextRecent,
      },
    });
    return true;
  } catch {
    return false;
  }
}
