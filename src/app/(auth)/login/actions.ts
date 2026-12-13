"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";

import { getClientIp, ipRateLimitKeyPart } from "@/lib/anti-spam/context";
import { attemptLogin } from "@/lib/admin/login";
import { getEnv } from "@/lib/config/env";

import type { LoginState } from "./login-state";
import { sanitizeNext } from "./next-path";

/**
 * Login Server Action.
 *
 * Deliberately does NOT call assertAdmin: login is the pre-auth path, so there is no session
 * to assert yet. The IP rate limit inside attemptLogin is its guard.
 *
 * This file has no `export const dynamic`: a "use server" module may only export async
 * functions. The login page carries `dynamic = "force-dynamic"` instead.
 */

const GENERIC_ERROR = "Email hoặc mật khẩu không đúng.";
const LOCKED_ERROR = "Quá nhiều lần thử. Vui lòng thử lại sau ít phút.";
const DEGRADED_ERROR = "Hệ thống tạm thời không khả dụng. Vui lòng thử lại.";

const MAX_EMAIL_LENGTH = 254;
const MAX_PASSWORD_LENGTH = 128;
const MAX_NEXT_LENGTH = 2048;

/**
 * `next` is validated by ./next-path (shared with the Server Component) so this action and
 * the page cannot drift: one copy of the open-redirect guard.
 */

type ParsedSetCookie = {
  readonly name: string;
  readonly value: string;
  readonly httpOnly: boolean;
  readonly secure: boolean;
  readonly maxAge: number | undefined;
};

/**
 * Splits a Set-Cookie header value into the pieces cookies().set needs. The values here are
 * produced by our own serializers, so this is a parse of trusted output, not of user input.
 */
function parseSetCookie(header: string): ParsedSetCookie | null {
  const [pair, ...rawAttrs] = header.split(";");
  if (pair === undefined) {
    return null;
  }
  const separator = pair.indexOf("=");
  if (separator <= 0) {
    return null;
  }
  const name = pair.slice(0, separator).trim();
  const value = pair.slice(separator + 1).trim();
  const attrs = rawAttrs.map((attr) => attr.trim().toLowerCase());
  const maxAgeAttr = attrs.find((attr) => attr.startsWith("max-age="));
  const maxAge = maxAgeAttr === undefined ? undefined : Number.parseInt(maxAgeAttr.slice(8), 10);
  return {
    name,
    value,
    httpOnly: attrs.includes("httponly"),
    secure: attrs.includes("secure"),
    maxAge: Number.isFinite(maxAge) ? maxAge : undefined,
  };
}

export async function loginAction(_prevState: LoginState, formData: FormData): Promise<LoginState> {
  const email = String(formData.get("email") ?? "").slice(0, MAX_EMAIL_LENGTH);
  const password = String(formData.get("password") ?? "").slice(0, MAX_PASSWORD_LENGTH);
  const next = sanitizeNext(String(formData.get("next") ?? "").slice(0, MAX_NEXT_LENGTH));

  const headerBag = await headers();
  const ipPart = ipRateLimitKeyPart(getClientIp(headerBag).ip);
  const isProduction = getEnv().NODE_ENV === "production";

  const outcome = await attemptLogin(email, password, { ipPart, isProduction });

  if (outcome.status === "ok") {
    const cookieStore = await cookies();
    const session = parseSetCookie(outcome.setCookie);
    const lastEmail = parseSetCookie(outcome.lastEmailCookie);
    if (session !== null) {
      cookieStore.set({
        name: session.name,
        value: session.value,
        httpOnly: session.httpOnly,
        secure: session.secure,
        sameSite: "lax",
        path: "/",
        maxAge: session.maxAge,
      });
    }
    if (lastEmail !== null) {
      // The serialized cookie value is percent-encoded once. cookies().set encodes again,
      // so decode here to store exactly one level of encoding (what the page expects).
      let lastEmailValue = lastEmail.value;
      try {
        lastEmailValue = decodeURIComponent(lastEmail.value);
      } catch {
        lastEmailValue = lastEmail.value;
      }
      cookieStore.set({
        name: lastEmail.name,
        value: lastEmailValue,
        httpOnly: lastEmail.httpOnly,
        secure: lastEmail.secure,
        sameSite: "lax",
        path: "/",
        maxAge: lastEmail.maxAge,
      });
    }
    // redirect() works by throwing; it MUST be called outside any try/catch.
    redirect(next);
  }

  if (outcome.status === "locked") {
    return { error: LOCKED_ERROR };
  }
  if (outcome.status === "degraded") {
    return { error: DEGRADED_ERROR };
  }
  // invalid_credentials and inactive collapse to one message: an inactive account must not
  // be distinguishable from a wrong password.
  return { error: GENERIC_ERROR };
}
