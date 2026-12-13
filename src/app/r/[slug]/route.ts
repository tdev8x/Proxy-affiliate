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
import { touchVisitorSession } from "@/lib/visitor/session";

// The single visitor-facing click endpoint. Postgres writes are limited to serve-path
// bookkeeping, all best-effort: one VisitorSession touch (#11-A), then — on the serve path
// only, once a link is actually chosen — ONE ClickLog row (stage=REQUEST, isValid=true) and
// the visitor's clickCount/recentLinkIds advance (#11-B). Redis holds rate counters. NO
// DailyStat row is written (that is a later analytics step) and no AdminAuditLog — visitor
// traffic is not an admin action. Reject/fallback paths write no ClickLog row, which is what
// stops a bot flood from writing one row per hit; four countable reject reasons leave only a
// Redis diagnostic counter (rl:rej:*) consumed by the D44 rollup.
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

// A public slug is lowercase a-z, digits and hyphen, 1..64 chars. Anything else is rejected
// before a database query is attempted.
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

/** Short friendly throttled page (HTTP 429). */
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

/** Friendly "temporarily unavailable" page (HTTP 503). Never a bare 404. */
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

/**
 * The three-tier fallback from product decision P2, implemented ONCE and reused by the
 * no-campaign, out-of-window, no-eligible-link and no-selection paths:
 *   campaign.fallbackUrl  ->  global_fallback_url setting  ->  static unavailable page.
 * The two URL tiers are validated by DIFFERENT layers and both are still escaped by
 * renderInterstitial before reaching the browser:
 *  - campaign.fallbackUrl is a raw DB column (Campaign.fallbackUrl, unvalidated at write
 *    time), so it is re-validated here at serve time via isServedUrl; a non-http(s) value
 *    is dropped and the chain falls through to the global tier.
 *  - global_fallback_url is validated by the settings registry schema, so it is NOT
 *    re-validated here (double validation would hide which layer produced a bad value).
 * A real visitor never receives a bare 404.
 */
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
  // Set-Cookie to attach to every response produced AFTER the identity is resolved. It stays
  // undefined for responses produced before that point (malformed slug, gate rejection), so
  // those never carry a Set-Cookie.
  let identityHeaders: Record<string, string> | undefined;

  try {
    // The affiliate token arrives as the `t` query param (licence-server
    // /api/free/finish redirects to cfg.affProxy + '?t=' + token). Stamping visited_at on the
    // licence server is best-effort: it never touches the redirect path constructed below.
    const affiliateToken = new URL(request.url).searchParams.get("t");

    // (b) Slug shape first: reject a malformed slug without touching the database.
    const { slug } = await context.params;
    if (!SLUG_PATTERN.test(slug)) {
      return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE);
    }

    // (c) Request-context gate. A gate rejection is a FILTER, not a throttle, so it is a
    // 503 unavailable page — never a 429. The reason stays server-side: it must not be
    // rendered into the public document.
    const gate = await evaluateRequestGate(request.headers);
    if (gate.reject !== null) {
      // Reject-reason counter: a DIAGNOSTIC hint for the D44 rollup, so spamClicks /
      // rateLimited / outOfWindow can be filled without banking a ClickLog row per rejected
      // request. It never changes this response: the counter write is awaited (a detached
      // promise can be dropped in a serverless runtime) but is never-throwing, so an outage
      // leaves the 503 byte-identical. The row-based rejection log is deliberately NOT written
      // here (see route.ts:22-27): that rule is exactly what stops a bot flood writing rows.
      // The reason is narrowed by the runtime guard, so one this module does not count is
      // skipped rather than written under an unreadable key.
      if (isCountableRejectReason(gate.reject)) {
        await countReject(gate.reject, new Date());
      }
      return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE);
    }

    // (d) All settings this request can need, read as ONE batch: one Postgres findMany
    // for cache misses, and the Redis reads happen in parallel. The
    // settings snapshot is taken once per request — a value written mid-request is picked
    // up on the next request, which is the same contract the staged reads had in practice.
    // global_fallback_url is included even though only fallback paths use it: one extra
    // parallel read is cheaper than a second batch on the fallback path.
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

    // (c→d) Anonymous visitor identity. Placed AFTER the gate so a gate-rejected request never
    // mints an identity, and BEFORE safe mode so every later response carries the cookie.
    // resolveVisitor is pure; the VisitorSession upsert runs LATER, only after both rate-limit
    // gates admit the request (see below) — decision Q1(b): a rate-limited request is not a
    // session, so it must not amplify writes on the VisitorSession table.
    const resolvedVisitor = resolveVisitor(
      request.headers.get("cookie"),
      getEnv().NODE_ENV === "production",
    );
    identityHeaders =
      resolvedVisitor.setCookie === null
        ? undefined
        : { [INTERSTITIAL_HEADER_SET_COOKIE]: resolvedVisitor.setCookie };

    // (d) Safe mode short-circuits everything after the gate. Auto-expiry (Q4): the mode is
    // effective only while now is before safe_mode_until; safe_mode_until = 0 means no
    // deadline (manual toggle only). Expired safe mode self-clears by read-side evaluation —
    // no background job, no write-back — the next request simply proceeds normally.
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

    // (e) Two independent rate-limit windows. The minute window is consumed first and a
    // minute-blocked visitor must NOT consume a daily unit, so the day window is only
    // touched once the minute decision allowed the request.
    //
    // Degradation contract: a degraded decision (Redis unreachable) returns allowed=true
    // and MUST be honoured — a rate-limit outage must never block a paid click, so a
    // degraded decision is never turned into a 429.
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

    // (e→f) Identity bookkeeping, write-after-throttle (decision Q1(b)). Reached ONLY after
    // both windows admitted the request, so the two 429 returns above execute with
    // identityHeaders set but NO VisitorSession write: a rate-limited request is not a
    // session, so it must not amplify writes on the VisitorSession table. The upsert is
    // still awaited (never detached — a detached promise in a serverless runtime can be
    // dropped silently after the response is returned) and its result is still ignored on
    // purpose, so the redirect path stays byte-identical whether storage is up or down.
    // The returned row feeds the dedup filter below and the ClickLog.visitorSessionId.
    const visitorTouch = await touchVisitorSession(resolvedVisitor.visitorKey, new Date());
    const visitorSessionId = visitorTouch?.id ?? null;
    const recentLinkIds = visitorTouch?.recentLinkIds ?? [];

    // (f) Load the campaign and its links in one query.
    const campaign = await getPrisma().campaign.findUnique({
      where: { slug },
      include: { links: true },
    });
    if (campaign === null || !campaign.isActive) {
      // No campaign fallback URL exists when the campaign is missing or inactive, so the
      // chain starts at global_fallback_url.
      return serveFallback(null, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    // (g) Campaign scheduling window. One `now` shared by the predicate and the counter, so a
    // click on a UTC-day boundary cannot be judged inside one day and counted on another.
    // OUT_OF_WINDOW is the ONLY fallback branch that counts: a scheduling fact about the
    // visitor's arrival, unlike a missing campaign / link, which is an operator fault.
    const windowNow = new Date();
    if (!isWithinWindow(campaign, windowNow)) {
      await countReject("OUT_OF_WINDOW", windowNow);
      return serveFallback(campaign.fallbackUrl, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    // (h) Exclude zero-weight links BEFORE dedup: an unseen but unselectable link must
    // never displace the last eligible recent link. A row whose stored urlHash no longer matches its
    // destinationUrl (tampered or legacy drift) is treated as ineligible — same class as
    // missing campaign/link, an operator fault, so it falls through the existing fallback
    // chain WITHOUT counting a new reject reason. No new stat, no new registry key.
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

    // (i) Split is opt-in. Never route to an unconfigured or disabled provider when
    // enabled, even if the profile query fails. The existing fallback handles an empty pool.
    const profiles = settings.platform_split_enabled
      ? await getPrisma().platformProfile.findMany({
          where: { isEnabled: true, trafficWeight: { gt: 0 } },
          select: { provider: true, isEnabled: true, trafficWeight: true },
        }).catch(() => [])
      : null;
    // A disabled local provider must not displace an eligible global alternative.
    if (profiles) {
      const enabled = new Set(profiles.map(profile => profile.provider));
      candidates = candidates.filter(link => enabled.has(link.provider));
    }
    const eligible = geoPool(candidates, settings.geo_routing_mode, gate.country);
    const platformPool = profiles ? selectPlatformPool(eligible, profiles) : eligible;

    // Prefer unseen links only within the selected platform (or all links if split is off).
    const deduped = platformPool.filter((c) => !recentLinkIds.includes(c.id));
    const pool = deduped.length > 0 ? deduped : platformPool;

    // (j) Weighted selection across the survivors of the dedup preference.
    const chosen = selectLink(pool);
    if (chosen === null) {
      return serveFallback(campaign.fallbackUrl, settings.global_fallback_url, settings.hidden_tab_timeout_s, identityHeaders);
    }

    // (k) Serve-path bookkeeping, write-after-selection. Awaited (never detached) and each
    // is never-throwing, so a storage failure leaves this 200 byte-identical to the no-write
    // outcome. Order: the ClickLog row first (it references the touched session id), then the
    // visitor's clickCount / dedup-ring advance (#11-B). No other path reaches these lines.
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

    // (k→) Best-effort visited_at stamp on the licence server (GĐ-C3-AFF). Detached with
    // void + .catch(() => {}): a licence-server outage cannot delay, block, 500 or change the
    // destination of the redirect. A falsy token resolves to 'skipped' with zero fetches.
    void markFreeVisit(affiliateToken).catch(() => {});

    // (l) Render the interstitial with visibility handling in either mode.
    //
    // Token mode mints AFTER bookkeeping (a minted-then-abandoned token would be a write with
    // no matching ClickLog row) and binds to the SAME visitorKey the claim endpoint will
    // derive, so a token cannot be claimed from another browser.
    //
    // stored:false means Redis refused the single-use marker: the token is cryptographically
    // valid but could never be consumed, so serving it would trade a working redirect for a
    // dead one. Fall through to direct instead of failing the click.
    //
    // serveFallback() deliberately stays direct and takes no part in this switch: it has no
    // chosen link (no linkId to mint against) and it is the last-resort path, so a Redis
    // dependency there could convert a working fallback into a broken one.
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
    // Defensive only: every dependency above degrades internally, so this is unreachable in
    // practice. It exists so the route can never surface a 500 or a bare 404 to a visitor.
    return htmlResponse(renderUnavailablePage(), INTERSTITIAL_STATUS_UNAVAILABLE, identityHeaders);
  }
}
