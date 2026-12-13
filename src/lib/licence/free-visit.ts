import "server-only";

import { createHash } from "node:crypto";

import { getEnv } from "@/lib/config/env";


const TIMEOUT_MS = 2500;
const TOKEN_PATTERN = /^[A-Za-z0-9._-]{1,1024}$/;
const TOKEN_PREFIX_HEX_LENGTH = 8;

export type FreeVisitResult = "ok" | "skipped" | "failed";

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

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

if (licenceEnv.LIC_INTERNAL_SECRET === undefined) {
  logDisabledOnce();
}

function tokenPrefix(token: string): string {
  return createHash("sha256")
    .update(token, "utf8")
    .digest("hex")
    .slice(0, TOKEN_PREFIX_HEX_LENGTH);
}

function logFailure(status: number | string, prefix: string): void {
  console.log(
    JSON.stringify({ event: "free-visit failed", outcome: "failed", status, tokenPrefix: prefix }),
  );
}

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
