import "server-only";

import { ClickStage, type LinkRole, type ProviderType, RejectReason } from "@prisma/client";
import { z } from "zod";

import { evaluateRequestGate } from "@/lib/anti-spam/gate";
import { consumeClaimRejectRateLimit } from "@/lib/anti-spam/rate-limit";
import { type RecordClaimEventInput, recordClaimEvent } from "@/lib/click-log/record";
import {
  CLAIM_REJECT_GLOBAL_KEY_PART,
  CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN,
  CLAIM_REJECT_LOG_LIMIT_PER_MIN,
  CLAIM_REPLAY_WINDOW_S,
  CLAIM_THANKYOU_PATH,
  REDIS_KEY_PREFIX_CLAIM_OK,
} from "@/lib/config/constants";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";
import { geoPool } from "@/lib/rotator/geo";
import { canonicalizeUrl, isServedUrl, isUrlHashIntact } from "@/lib/rotator/url-hash";
import { isTokenShaped, verifyLinkToken } from "@/lib/security/token";
import { getSetting } from "@/lib/settings/read";
import {
  deriveVisitorKey,
  isWellFormedVisitorValue,
  parseVisitorCookie,
} from "@/lib/visitor/identity";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const claimBodySchema = z.object({ token: z.string().min(1).max(2048) });

const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function htmlResponse(html: string): Response {
  return new Response(html, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      ...SECURITY_HEADERS,
    },
  });
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function unavailableResponse(): Response {
  return jsonResponse({ status: "unavailable", thankYouUrl: CLAIM_THANKYOU_PATH });
}

function renderDefaultThankYou(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="origin">
<title>Thank you</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;background:#0f172a;color:#e2e8f0}main{max-width:30rem;padding:2rem;text-align:center}h1{font-size:1.25rem;font-weight:600;margin:0 0 0.75rem}p{margin:0;line-height:1.5;color:#cbd5e1}</style>
</head>
<body><main><h1>Thank you</h1><p>Your visit has been recorded. You can close this tab now.</p></main></body>
</html>`;
}

type ClaimOverrides = Pick<RecordClaimEventInput, "stage" | "isValid" | "rejectReason"> &
  Partial<
    Pick<
      RecordClaimEventInput,
      "linkId" | "campaignId" | "visitorSessionId" | "platform" | "linkRole"
    >
  >;

function claimRow(
  gate: { readonly ip: string; readonly userAgent: string; readonly country: string },
  overrides: ClaimOverrides,
): RecordClaimEventInput {
  return {
    linkId: null,
    campaignId: null,
    visitorSessionId: null,
    platform: null,
    linkRole: null,
    ...overrides,
    ip: gate.ip,
    userAgent: gate.userAgent,
    country: gate.country,
  };
}

async function recordRejectEvent(
  gate: { readonly ipKeyPart: string } & Parameters<typeof claimRow>[0],
  overrides: ClaimOverrides,
): Promise<void> {
  const ipDecision = await consumeClaimRejectRateLimit(
    gate.ipKeyPart,
    CLAIM_REJECT_LOG_LIMIT_PER_MIN,
  );
  if (!ipDecision.allowed) {
    return;
  }

  const globalDecision = await consumeClaimRejectRateLimit(
    CLAIM_REJECT_GLOBAL_KEY_PART,
    CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN,
  );
  if (!globalDecision.allowed) {
    return;
  }

  await recordClaimEvent(claimRow(gate, overrides));
}

async function serveDestination(
  gate: { readonly ipKeyPart: string } & Parameters<typeof claimRow>[0],
  verified: { readonly linkId: string; readonly jti: string; readonly visitorKey: string },
  isReplay: boolean,
): Promise<Response> {
  const visitorKey = "visitorKey" in verified ? verified.visitorKey : "";
  let link: {
    id: string;
    campaignId: string;
    destinationUrl: string;
    urlHash: string;
    countryCode: string | null;
    provider: ProviderType;
    role: LinkRole;
    isActive: boolean;
    archivedAt: Date | null;
  } | null = null;

  try {
    link = await getPrisma().affiliateLink.findUnique({
      where: { id: verified.linkId },
      select: {
        id: true,
        campaignId: true,
        destinationUrl: true,
        urlHash: true,
        countryCode: true,
        provider: true,
        role: true,
        isActive: true,
        archivedAt: true,
      },
    });
  } catch {
    link = null;
  }

  if (
    link === null ||
    link.isActive !== true ||
    link.archivedAt !== null ||
    !isServedUrl(link.destinationUrl) ||
    !isUrlHashIntact(link)
  ) {
    await recordRejectEvent(gate, {
      stage: ClickStage.REDIRECT,
      isValid: false,
      rejectReason: RejectReason.NO_LINK_AVAILABLE,
      linkId: verified.linkId,
    });
    return unavailableResponse();
  }

  const mode = await getSetting("geo_routing_mode");
  if (!geoPool([link], mode, gate.country).length) {
    await recordRejectEvent(gate, {
      stage: ClickStage.REDIRECT, isValid: false, rejectReason: RejectReason.GEO_BLOCK,
      linkId: link.id, campaignId: link.campaignId,
    });
    return unavailableResponse();
  }

  let visitorSessionId: string | null = null;
  try {
    const session = await getPrisma().visitorSession.findUnique({
      where: { visitorKey },
      select: { id: true },
    });
    visitorSessionId = session?.id ?? null;
  } catch {
    visitorSessionId = null;
  }

  const context = {
    linkId: link.id,
    campaignId: link.campaignId,
    visitorSessionId,
    platform: link.provider,
    linkRole: link.role,
  };

  if (!isReplay) {
    try {
      await getRedis().set(
        `${REDIS_KEY_PREFIX_CLAIM_OK}${verified.jti}`,
        "1",
        "EX",
        CLAIM_REPLAY_WINDOW_S,
      );
    } catch {
    }

    await recordClaimEvent(
      claimRow(gate, {
        stage: ClickStage.LANDING_VIEW,
        isValid: true,
        rejectReason: RejectReason.NONE,
        ...context,
      }),
    );
    await recordClaimEvent(
      claimRow(gate, {
        stage: ClickStage.REDIRECT,
        isValid: true,
        rejectReason: RejectReason.NONE,
        ...context,
      }),
    );
  }

  return jsonResponse({
    status: "ok",
    destinationUrl: canonicalizeUrl(link.destinationUrl),
  });
}

export async function GET(): Promise<Response> {
  try {
    let configured = "";
    try {
      configured = await getSetting("thankyou_html");
    } catch {
      configured = "";
    }

    const html = configured.trim().length > 0 ? configured : renderDefaultThankYou();
    return htmlResponse(html);
  } catch {
    return htmlResponse(renderDefaultThankYou());
  }
}

export async function POST(request: Request): Promise<Response> {
  try {
    let token: string;
    try {
      const parsed = claimBodySchema.safeParse(await request.json());
      if (!parsed.success) {
        return unavailableResponse();
      }
      token = parsed.data.token;
    } catch {
      return unavailableResponse();
    }

    if (!isTokenShaped(token)) {
      return unavailableResponse();
    }

    const gate = await evaluateRequestGate(request.headers);
    if (gate.reject !== null) {
      return unavailableResponse();
    }

    const rawVisitor = parseVisitorCookie(request.headers.get("cookie"));
    if (rawVisitor === null || !isWellFormedVisitorValue(rawVisitor)) {
      return unavailableResponse();
    }
    const visitorKey = deriveVisitorKey(rawVisitor);

    const verified = await verifyLinkToken(token, visitorKey);

    if (verified.status === "degraded") {
      return unavailableResponse();
    }

    if (verified.status === "replay") {
      return await serveDestination(gate, verified,  true);
    }

    if (verified.status === "consumed") {
      await recordRejectEvent(gate, {
        stage: ClickStage.REDIRECT,
        isValid: false,
        rejectReason: RejectReason.ALREADY_CLAIMED,
      });
      return unavailableResponse();
    }

    if (verified.status === "invalid") {
      await recordRejectEvent(gate, {
        stage: ClickStage.REDIRECT,
        isValid: false,
        rejectReason: RejectReason.INVALID_TOKEN,
      });
      return unavailableResponse();
    }

    return await serveDestination(gate, verified, false);
  } catch {
    return unavailableResponse();
  }
}

