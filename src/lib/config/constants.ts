// Pure literals only: no module dependencies, no environment access. Safe on the client.

export const COOKIE_VISITOR_ID = "aff_vid" as const; // visitor cookie name — single source of truth; a client-safe literal the server-only visitor module imports instead of redeclaring it in a second place.
export const COOKIE_VISITOR_MAX_AGE_S = 400 * 24 * 60 * 60;
export const COOKIE_ADMIN_SESSION = "aff_sess" as const;
export const COOKIE_ADMIN_MAX_AGE_S = 60 * 60 * 8;
// The last successful login email, read by the client to pre-fill the email field on the
// login page. NOT a secret and NOT HttpOnly on purpose: the login form must be able to
// read it before authentication, so it is set without HttpOnly (see login.ts).
export const COOKIE_ADMIN_LAST_EMAIL = "aff_last_email" as const;
export const COOKIE_ADMIN_LAST_EMAIL_MAX_AGE_S = 30 * 24 * 60 * 60;

export const HEADER_CF_CONNECTING_IP = "cf-connecting-ip" as const;
export const HEADER_CF_IPCOUNTRY = "cf-ipcountry" as const;
export const HEADER_X_FORWARDED_FOR = "x-forwarded-for" as const;
export const HEADER_USER_AGENT = "user-agent" as const;
export const HEADER_ACCEPT_LANGUAGE = "accept-language" as const;
export const HEADER_SEC_FETCH_MODE = "sec-fetch-mode" as const;

export const REDIS_KEY_PREFIX_SETTING = "settings:" as const;
export const REDIS_KEY_PREFIX_RATE_IP_MIN = "rl:ip:min:" as const;
export const REDIS_KEY_PREFIX_RATE_IP_DAY = "rl:ip:day:" as const;
// Login uses its own counter family. It must NEVER share "rl:ip:min:" with the visitor
// route: a burst of anonymous clicks would otherwise spend the operator's 10-attempt
// login budget, locking the OWNER out of the dashboard for the rest of the minute.
export const REDIS_KEY_PREFIX_RATE_LOGIN_MIN = "rl:login:min:" as const;

// Claim-reject write budget. Its own family on purpose: this counter caps how many
// DIAGNOSTIC rows one IP may create per minute. It must never share "rl:ip:min:" with the
// visitor leg, because a rejected claim is not a visitor click and must not spend the
// visitor's paid-click allowance.
export const REDIS_KEY_PREFIX_CLAIM_REJECT_MIN = "rl:claim:reject:min:" as const;

// Reject-reason counters consumed by the D44 rollup. Deliberately NO TTL: a day-bucketed
// counter with a 24h TTL can expire BEFORE the rollup reads it, losing the whole day with no
// error. These live until the rollup deletes the day. noeviction (D45) keeps them resident.
export const REDIS_KEY_PREFIX_REJECT_COUNTER = "rl:rej:" as const;

// Rows a single IP may write per minute on the claim endpoint's reject paths. This is an
// abuse ceiling, not a product knob, so it is a constant rather than a registry key: making
// it configurable would force a batch change in /r/[slug] and a new env key for no operator
// benefit. Choose 20: legitimate traffic produces at most one such row per real edge case
// (expired tab, double-click, stale link), and even a busy CGNAT address stays far below it,
// while it still bounds an attacker to 20 rows/minute/IP instead of unbounded.
export const CLAIM_REJECT_LOG_LIMIT_PER_MIN = 20 as const;

/**
 * Global ceiling on claim-reject rows written per minute, across ALL key parts.
 *
 * Why this exists (D41): the per-IP cap (`CLAIM_REJECT_LOG_LIMIT_PER_MIN`) is a fairness
 * rule, not a write bound — a botnet with N IPs still writes N×20 rows/min. This cap bounds
 * the total, so write amplification is finite no matter how many IPs or visitor cookies are
 * rotated. It deliberately reuses the `rl:claim:reject:min:` family with the fixed key part
 * `"global"`, so no new prefix and no new Redis command is introduced.
 *
 * Consequence accepted: an attacker can exhaust this budget and blind the operator to
 * legitimate reject rows for the rest of the minute. Reject rows are diagnostics, not the
 * paid funnel (LANDING_VIEW/REDIRECT), so losing them costs visibility, never revenue.
 */
export const CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN = 100 as const;
export const CLAIM_REJECT_GLOBAL_KEY_PART = "global" as const;

/**
 * D43: after a claim succeeds, remember that success for a short window under a SEPARATE
 * prefix (`tokc:`, not `tok:` — a `keys("tok:*")` scan must not confuse the two).
 *
 * The window exists because the losing side of a network failure is the visitor, not the
 * attacker: the server has already consumed the token and written two valid rows, so a
 * retry that is told "consumed" throws away a conversion the operator already paid for.
 * 60 s is long enough for one browser retry and short enough that a leaked URL is not
 * reusable in any practical sense.
 */
export const REDIS_KEY_PREFIX_CLAIM_OK = "tokc:" as const;
export const CLAIM_REPLAY_WINDOW_S = 60 as const;

/**
 * Substitute for an empty keyPart so an unidentifiable client lands in its own namespace.
 * The three namespaces "v4:", "v6:" and "unknown" are disjoint: a client whose IP cannot
 * be derived must never collide with a real bucket, while still being rate-limited as a
 * single shared (capped) bucket so nothing bypasses the limit.
 */
export const RATE_LIMIT_UNKNOWN_KEY_PART = "unknown" as const;
export const REDIS_KEY_PREFIX_TOKEN = "tok:" as const;
export const REDIS_KEY_VERSION_COUNTER = "cfgver:counter" as const;

// Interstitial route (/r/[slug]) — the visitor-facing click endpoint.
export const INTERSTITIAL_PATH_PREFIX = "/r/" as const;
export const INTERSTITIAL_STATUS_THROTTLED = 429 as const;
export const INTERSTITIAL_STATUS_UNAVAILABLE = 503 as const;
export const INTERSTITIAL_CACHE_CONTROL = "no-store" as const;

// Set-Cookie header name for the interstitial route. The visitor cookie is set by the
// server and is HttpOnly, so it is not subject to script-writeable storage eviction (a
// page script cannot read or clear it, so it survives client-side storage pressure).
export const INTERSTITIAL_HEADER_SET_COOKIE = "set-cookie" as const;

// Terminal thank-you URL returned to the claim client. It is the same handler that serves
// the thank-you document (GET /api/claim), so the client never needs a second route.
export const CLAIM_THANKYOU_PATH = "/api/claim" as const;
