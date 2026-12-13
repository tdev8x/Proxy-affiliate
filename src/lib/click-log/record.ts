import "server-only";

import { createHmac, createHash } from "node:crypto";

import { ClickStage, type LinkRole, type ProviderType, RejectReason } from "@prisma/client";

import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";


export function hashIp(rawIp: string): string {
  return createHmac("sha256", getEnv().VISITOR_COOKIE_SECRET).update(rawIp).digest("hex");
}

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
