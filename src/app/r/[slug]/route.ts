import "server-only";

import { evaluateRequestGate } from "@/lib/anti-spam/gate";
import { consumeRateLimit } from "@/lib/anti-spam/rate-limit";
import { countReject, isCountableRejectReason } from "@/lib/anti-spam/reject-counter";
import { recordClickLog, recordVisitorClick } from "@/lib/click-log/record";
import { markFreeVisit } from "@/lib/licence/free-visit";
import {
  CLAIM_THANKYOU_PATH,
  INTERSTITIAL_CACHE_CONTROL,
  INTERSTITIAL_HEADER_SET_COOKIE,
  INTERSTITIAL_STATUS_THROTTLED,
  INTERSTITIAL_STATUS_UNAVAILABLE,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";
import { mintLinkToken } from "@/lib/security/token";
import { geoPool } from "@/lib/rotator/geo";
import { renderInterstitial } from "@/lib/rotator/render";
import { selectLink, selectPlatformPool } from "@/lib/rotator/select-link";
import { isServedUrl, isUrlHashIntact } from "@/lib/rotator/url-hash";
import { isWithinWindow, matchesTags } from "@/lib/rotator/window";
import { getSettings } from "@/lib/settings/read";
import { resolveVisitor } from "@/lib/visitor/identity";
import { requiresSecureCookie } from "@/lib/config/cookie-transport";
import { touchVisitorSession } from "@/lib/visitor/session";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SLUG_PATTERN = /^[a-z0-9-]{1,64}$/;

type RouteContext = { params: Promise<{ slug: string }> };

function htmlResponse(
  html: string,
  status: number,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(html, {
    status,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": INTERSTITIAL_CACHE_CONTROL,
      ...extraHeaders,
    },
  });
}

function renderThrottledPage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Slow down</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0}main{max-width:30rem;padding:2rem;text-align:center}</style>
</head>
<body><main><h1>Too many requests</h1><p>You have opened this link a lot in a short time. Please wait a minute and try again.</p></main></body>
</html>`;
}

function renderUnavailablePage(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>Temporarily unavailable</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,sans-serif;background:#0f172a;color:#e2e8f0}main{max-width:30rem;padding:2rem;text-align:center}</style>
</head>
<body><main><h1>This link is temporarily unavailable</h1><p>Please try again in a moment.</p></main></body>
</html>`;
}

async function serveFallback(
  campaignFallbackUrl: string | null,
  globalFallbackUrl: string,
  hiddenTimeoutSeconds: number,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  let target = isServedUrl(campaignFallbackUrl) ? campaignFallbackUrl : null;

  if (target === null) {
    if (globalFallbackUrl.trim().length > 0) {
      target = globalFallbackUrl;
    }
  }

  if (target !== null) {
    return htmlResponse(
      renderInterstitial({
        destinationUrl: target,
        hiddenTimeoutSeconds,
        delayMs: 0,
        copy: "",
        title: "Redirecting…",
      }),
      200,
      extraHeaders,
    );
  }

  return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE, extraHeaders);
}

export async function GET(request: Request, context: RouteContext): Promise<Response> {
  let identityHeaders: Record<string, string> | undefined;

  try {
    const affiliateToken = new URL(request.url).searchParams.get("t");

    const { slug } = await context.params;
    if (!SLUG_PATTERN.test(slug)) {
      return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE);
    }

    const gate = await evaluateRequestGate(request.headers);
    if (gate.reject !== null) {
      if (isCountableRejectReason(gate.reject)) {
        await countReject(gate.reject, new Date());
      }
      return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE);
    }

    const settings = await getSettings([
      "safe_mode_enabled",
      "safe_mode_html",
      "safe_mode_until",
      "ip_rate_limit_min",
      "ip_rate_limit_day",
      "interstitial_delay_ms",
      "interstitial_copy",
      "global_fallback_url",
      "visitor_dedup_size",
      "link_token_ttl_s",
      "platform_split_enabled",
      "geo_routing_mode",
      "hidden_tab_timeout_s",
    ] as const);

    const resolvedVisitor = resolveVisitor(
      request.headers.get("cookie"),
      requiresSecureCookie(request.headers),
    );
    identityHeaders =
      resolvedVisitor.setCookie === null
        ? undefined
        : { [INTERSTITIAL_HEADER_SET_COOKIE]: resolvedVisitor.setCookie };

    const nowMs = Date.now();
    const safeModeActive =
      settings.safe_mode_enabled &&
      (settings.safe_mode_until === 0 || nowMs < settings.safe_mode_until * 1000);
    if (safeModeActive) {
      const safeModeHtml = settings.safe_mode_html;
      if (safeModeHtml.trim().length > 0) {
        return htmlResponse(safeModeHtml, INTERSTITIAL_STATUS_UNAVAILABLE, identityHeaders);
      }
      return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE, identityHeaders);
    }

    const ipRateLimitMin = settings.ip_rate_limit_min;
    const ipRateLimitDay = settings.ip_rate_limit_day;

    const minuteDecision = await consumeRateLimit("min", gate.ipKeyPart, ipRateLimitMin);
    if (!minuteDecision.degraded && !minuteDecision.allowed) {
      await countReject("RATE_LIMIT", new Date());
      return htmlResponse(renderThrottledPage(), INTERSTITIAL_STATUS_THROTTLED, identityHeaders);
    }

    const dayDecision = await consumeRateLimit("day", gate.ipKeyPart, ipRateLimitDay);
    if (!dayDecision.degraded && !dayDecision.allowed) {
      await countReject("RATE_LIMIT", new Date());
      return htmlResponse(renderThrottledPage(), INTERSTITIAL_STATUS_THROTTLED, identityHeaders);
    }

    const visitorTouch = await touchVisitorSession(resolvedVisitor.visitorKey, new Date());
    const visitorSessionId = visitorTouch?.id ?? null;
    const recentLinkIds = visitorTouch?.recentLinkIds ?? [];

    const campaign = await getPrisma().campaign.findUnique({
      where: { slug },
      include: { links: true },
    });
    if (campaign === null || !campaign.isActive) {
      return serveFallback(null, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    const windowNow = new Date();
    if (!isWithinWindow(campaign, windowNow)) {
      await countReject("OUT_OF_WINDOW", windowNow);
      return serveFallback(campaign.fallbackUrl, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    let candidates = campaign.links.filter(
      (link) =>
        link.isActive &&
        link.archivedAt === null &&
        link.weight > 0 &&
        matchesTags(link.tags, campaign.preferredTags) &&
        isUrlHashIntact(link),
    );
    if (candidates.length === 0) {
      return serveFallback(campaign.fallbackUrl, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    const profiles = settings.platform_split_enabled
      ? await getPrisma().platformProfile.findMany({
          where: { isEnabled: true, trafficWeight: { gt: 0 } },
          select: { provider: true, isEnabled: true, trafficWeight: true },
        }).catch(() => [])
      : null;
    if (profiles) {
      const enabled = new Set(profiles.map(profile => profile.provider));
      candidates = candidates.filter(link => enabled.has(link.provider));
    }
    const eligible = geoPool(candidates, settings.geo_routing_mode, gate.country);
    const platformPool = profiles ? selectPlatformPool(eligible, profiles) : eligible;

    const deduped = platformPool.filter((c) => !recentLinkIds.includes(c.id));
    const pool = deduped.length > 0 ? deduped : platformPool;

    const chosen = selectLink(pool);
    if (chosen === null) {
      return serveFallback(campaign.fallbackUrl, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    await recordClickLog({
      campaignId: campaign.id,
      linkId: chosen.id,
      visitorSessionId,
      ip: gate.ip,
      userAgent: gate.userAgent,
      country: gate.country,
      platform: chosen.provider,
      linkRole: chosen.role,
    });
    await recordVisitorClick(
      resolvedVisitor.visitorKey,
      chosen.id,
      settings.visitor_dedup_size,
      new Date(),
    );

    void markFreeVisit(affiliateToken).catch(() => {});

    const delayMs = settings.interstitial_delay_ms;
    const copy = settings.interstitial_copy;

    if (getEnv().INTERSTITIAL_RENDER_MODE === "token") {
      const minted = await mintLinkToken(
        chosen.id,
        resolvedVisitor.visitorKey,
        settings.link_token_ttl_s,
      );
      if (minted.stored) {
        return htmlResponse(
          renderInterstitial({
            mode: "token",
            token: minted.token,
            lifetimeMs: minted.expiresAt * 1000 - Date.now(),
            hiddenTimeoutSeconds: settings.hidden_tab_timeout_s,
            claimPath: CLAIM_THANKYOU_PATH,
            delayMs,
            copy,
            title: "Redirecting…",
          }),
          200,
          identityHeaders,
        );
      }
    }

    return htmlResponse(
      renderInterstitial({
        destinationUrl: chosen.destinationUrl,
        hiddenTimeoutSeconds: settings.hidden_tab_timeout_s,
        delayMs,
        copy,
        title: "Redirecting…",
      }),
      200,
      identityHeaders,
    );
  } catch {
    return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE, identityHeaders);
  }
}
