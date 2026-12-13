import "server-only";

import { createHash } from "node:crypto";

import { getEnv } from "@/lib/config/env";

/**
 * Stamps visited_at on the licence server so /api/free/finish can issue a free key.
 *
 * Best-effort by design: the affiliate /r/[slug] redirect must never depend on it. Every
 * outcome — no token, feature disabled, a bad token shape, a non-2xx, a timeout or a
 * network error — resolves to a plain result string and NEVER throws. The caller detaches
 * the promise (`void markFreeVisit(t).catch(() => {})`), so this module cannot delay, block
 * or change the served redirect even when the licence server is down.
 *
 * The licence-server secret travels only in the internal secret request header: it never
 * enters a URL, a log line or a response body. Failures log a single structured line carrying
 * only the outcome, the HTTP status (or error code) and an 8-hex SHA-256 prefix of the token —
 * never the token and never the secret.
 */

const TIMEOUT_MS = 2500;
const TOKEN_PATTERN = /^[A-Za-z0-9._-]{1,1024}$/;
const TOKEN_PREFIX_HEX_LENGTH = 8;

export type FreeVisitResult = "ok" | "skipped" | "failed";

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

// The boot-time view of the licence-server config. getEnv() is cached, so reading it once at
// module load matches the process-lifetime value every other module sees.
const licenceEnv = getEnv();

let disabledLogged = false;

function logDisabledOnce(): void {
  if (disabledLogged) {
    return;
  }
  disabledLogged = true;
  console.log(
    JSON.stringify({ event: "free-visit disabled", reason: "LIC_INTERNAL_SECRET unset" }),
  );
}

// "logs once at boot": module evaluation runs once per process, so an unset secret is reported
// here rather than on every skipped request.
if (licenceEnv.LIC_INTERNAL_SECRET === undefined) {
  logDisabledOnce();
}

/** First 8 hex chars of SHA-256(token). Never reveals the token. */
function tokenPrefix(token: string): string {
  return createHash("sha256")
    .update(token, "utf8")
    .digest("hex")
    .slice(0, TOKEN_PREFIX_HEX_LENGTH);
}

/** One structured failure line: outcome + status (or error code) + token prefix only. */
function logFailure(status: number | string, prefix: string): void {
  console.log(
    JSON.stringify({ event: "free-visit failed", outcome: "failed", status, tokenPrefix: prefix }),
  );
}

/**
 * Best-effort POST of the affiliate `t` token to the licence server's internal visit route.
 * `fetchFn` is injected only for hermetic tests; production callers omit it.
 */
export async function markFreeVisit(
  token: string | null | undefined,
  fetchFn: FetchLike = globalThis.fetch as unknown as FetchLike,
): Promise<FreeVisitResult> {
  if (token === null || token === undefined || token === "") {
    return "skipped";
  }

  if (licenceEnv.LIC_INTERNAL_SECRET === undefined) {
    logDisabledOnce();
    return "skipped";
  }

  if (!TOKEN_PATTERN.test(token)) {
    return "skipped";
  }

  const baseUrl = licenceEnv.LIC_INTERNAL_URL;
  if (baseUrl === undefined) {
    // Secret set but no base URL: a config gap, not a request failure. Stay silent per request
    // rather than emitting a failure log on every click.
    return "skipped";
  }

  const prefix = tokenPrefix(token);

  try {
    const response = await fetchFn(`${baseUrl}/internal/free/visit`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-internal-secret": licenceEnv.LIC_INTERNAL_SECRET,
      },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });

    if (response.ok) {
      return "ok";
    }

    logFailure(response.status, prefix);
    return "failed";
  } catch (error: unknown) {
    const maybeCode = (error as { readonly code?: unknown } | null)?.code;
    const code =
      typeof maybeCode === "string"
        ? maybeCode
        : error instanceof Error
          ? error.name
          : String(error);
    logFailure(code, prefix);
    return "failed";
  }
}
