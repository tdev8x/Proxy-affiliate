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

/**
 * The public claim surface for Silent Bridge v2 (part 2 of 3).
 *
 * GET serves the terminal thank-you document (never a redirect, never a cookie, never a
 * destination URL). POST redeems exactly one one-time HMAC link token for its destination
 * URL and writes the two missing funnel stages (LANDING_VIEW, REDIRECT) to ClickLog.
 *
 * The POST response is deliberately a two-outcome oracle-free design: every non-ok path —
 * malformed body, junk token, gate rejection, missing cookie, invalid/consumed/degraded
 * token, unservable link, storage outage — returns the SAME 200 JSON body. A caller cannot
 * tell "wrong signature" from "already claimed" from "Redis down", so the endpoint never
 * reveals token validity.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const claimBodySchema = z.object({ token: z.string().min(1).max(2048) });

/**
 * Applied on the Response object itself; next.config.ts is untouched (its interstitial
 * headers cover /r/:slug* only). Same policy as the interstitial: the document is fully
 * self-contained, so default-src 'none' with 'unsafe-inline' for style/script is the
 * tightest policy that still renders.
 */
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

/**
 * The one uniform non-ok response. Status code and body are identical for every failure,
 * and the body never contains a destination URL. thankYouUrl is the static terminal path
 * the client navigates to.
 */
function unavailableResponse(): Response {
  return jsonResponse({ status: "unavailable", thankYouUrl: CLAIM_THANKYOU_PATH });
}

/** Built-in thank-you document used when thankyou_html is empty. No external asset. */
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

/** Builds one claim-stage row: request privacy context plus the caller's claim fields. */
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

/**
 * Writes a claim-stage reject row only while this IP is within its per-minute diagnostic
 * budget. Returns nothing: the caller's response is unaffected either way, so suppression
 * is invisible to the client and cannot become a "was my token good?" oracle.
 *
 * Degradation is deliberate and safe: on Redis failure the decision is degraded/allowed
 * (same contract as every other limiter here), so the row is still written. An attacker
 * cannot exploit that window because verifyLinkToken() needs the same Redis instance: when
 * Redis is down it returns "degraded" and the route returns before reaching any reject row.
 */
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

  // D41: second, global ceiling. Consumed only when the per-IP gate allowed, so this counter
  // measures actual row attempts across every key part. Denial here writes nothing.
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

  // Recheck the current destination on both first claim and replay. Never re-draw a link.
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
    // Write the marker before rows so a row-write failure still lets a retry collect the destination.
    try {
      await getRedis().set(
        `${REDIS_KEY_PREFIX_CLAIM_OK}${verified.jti}`,
        "1",
        "EX",
        CLAIM_REPLAY_WINDOW_S,
      );
    } catch {
      // A successful claim must not fail because its replay marker could not be stored.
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

/**
 * GET — the terminal thank-you document.
 *
 * Trust boundary (deliberate, mirrors safe_mode_html in /r/[slug]): thankyou_html is a
 * single-owner operator setting served VERBATIM as the complete HTML document. There is no
 * settings write path in the repo yet (src/lib/settings/write.ts does not exist), so the
 * value can only arrive through a trusted operator channel. It is NOT sanitized here on
 * purpose — A6/A8 must revisit this the moment a write path lands, because an untrusted
 * write would make this an XSS sink.
 */
export async function GET(): Promise<Response> {
  try {
    let configured = "";
    try {
      configured = await getSetting("thankyou_html");
    } catch {
      // Any settings failure degrades to the built-in document; the page must always render.
      configured = "";
    }

    const html = configured.trim().length > 0 ? configured : renderDefaultThankYou();
    return htmlResponse(html);
  } catch {
    // Defensive only: the body above cannot throw in practice.
    return htmlResponse(renderDefaultThankYou());
  }
}

/**
 * POST — redeem one one-time link token.
 *
 * request.json() + zod shape → isTokenShaped (zero-cost junk rejection) → request gate →
 * visitor cookie binding → verifyLinkToken (the ONLY consumption point: its atomic Redis
 * GETDEL happens inside). Nothing here re-implements or pre-reads the token key.
 *
 * The IP rate limiter is NOT consulted: the claim is the second leg of a visitor request
 * that the interstitial route already throttled, so a second budget here would double-count
 * one click.
 */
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
      // Malformed / empty JSON body: no crypto, no I/O, no row.
      return unavailableResponse();
    }

    if (!isTokenShaped(token)) {
      return unavailableResponse();
    }

    const gate = await evaluateRequestGate(request.headers);
    if (gate.reject !== null) {
      return unavailableResponse();
    }

    // A claim never mints an identity: only an existing, well-formed aff_vid cookie is
    // accepted, so this endpoint can never emit a Set-Cookie. resolveVisitor is
    // deliberately NOT called.
    const rawVisitor = parseVisitorCookie(request.headers.get("cookie"));
    if (rawVisitor === null || !isWellFormedVisitorValue(rawVisitor)) {
      return unavailableResponse();
    }
    const visitorKey = deriveVisitorKey(rawVisitor);

    const verified = await verifyLinkToken(token, visitorKey);

    if (verified.status === "degraded") {
      // Single use cannot be proven and nothing was consumed. No row: the token may still
      // be claimed once Redis recovers, and inventing an outcome here would corrupt the
      // funnel.
      return unavailableResponse();
    }

    if (verified.status === "replay") {
      // D43: the visitor's first attempt did succeed; only the response was lost. Re-serve
      // the identical success body WITHOUT writing rows again — LANDING_VIEW and REDIRECT
      // were already recorded on the first attempt, and recording them twice would inflate
      // the paid funnel far more than the retry is worth. Re-validation below is NOT
      // skipped: a link deactivated in the last 60 s must still refuse to serve.
      return await serveDestination(gate, verified, /* isReplay */ true);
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

    // status === "ok": the token is now consumed.
    return await serveDestination(gate, verified, false);
  } catch {
    // Defensive net: the endpoint must never surface a 500 or a bare error to the client.
    return unavailableResponse();
  }
}

