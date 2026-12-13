import "server-only";

import { cookies } from "next/headers";

import { COOKIE_ADMIN_SESSION } from "@/lib/config/constants";
import { verifySessionCookie, type AdminSession } from "@/lib/admin/session";

/**
 * The server-side authorization gate for the admin area.
 *
 * Role model: OPERATOR may read; OWNER may read and — via any ".write" action — write.
 *
 * Rules this module owns:
 *  - cookies() is async in Next 15 — it is awaited here, once.
 *  - This module is the ONLY place that reads the session cookie on the server. The admin
 *    layout and every Server Action call requireAdmin/assertAdmin; none re-implement the
 *    read, the verify, or the role check.
 *  - It imports server-only, so a client component that tries to import it fails the build
 *    instead of shipping the authorization logic to the browser.
 */

export type AdminAction =
  | "login"
  | "logout"
  | "admin.read"
  | "admin.write"
  | "campaign.write"
  | "link.write"
  | "setting.write"
  | "changelog.write";

export type RequireAdminResult =
  | { readonly ok: true; readonly session: AdminSession }
  | { readonly ok: false; readonly reason: "unauthenticated" | "forbidden" | "degraded" };

/**
 * Actions that mutate state require the OWNER role. Reads are open to any authenticated
 * admin. Every ".write" action — including setting.write and changelog.write — requires
 * OWNER, so the rule is expressed once, structurally, rather than per-action.
 */
function requiresOwner(action: AdminAction): boolean {
  return action.endsWith(".write");
}

/**
 * Verifies the session cookie and enforces role for `action`.
 *
 * A "degraded" verify (Redis unreachable) is NEVER treated as authenticated: it is its own
 * denial reason so a caller can tell "not logged in" from "system down" for logging, while
 * both still deny.
 */
export async function requireAdmin(action: AdminAction): Promise<RequireAdminResult> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_ADMIN_SESSION)?.value ?? null;
  const verdict = await verifySessionCookie(raw);

  if (verdict.status === "degraded") {
    return { ok: false, reason: "degraded" };
  }
  if (verdict.status !== "ok") {
    // absent / invalid / revoked all collapse to unauthenticated. The distinction is
    // deliberately not surfaced to the caller's response, only to logs if at all.
    return { ok: false, reason: "unauthenticated" };
  }

  if (requiresOwner(action) && verdict.session.role !== "OWNER") {
    return { ok: false, reason: "forbidden" };
  }

  return { ok: true, session: verdict.session };
}

/**
 * Throwing convenience wrapper for Server Actions.
 *
 * Two entry points exist on purpose: Server Actions need a single expression that aborts
 * the action, so assertAdmin throws; Router/Server Components and any caller that wants to
 * branch want the structured result, so requireAdmin returns it. Neither re-implements the
 * gate — assertAdmin is a thin wrapper over requireAdmin.
 */
export async function assertAdmin(action: AdminAction): Promise<AdminSession> {
  const result = await requireAdmin(action);
  if (!result.ok) {
    // Deliberately a constant, non-descriptive error: a Server Action that leaks
    // "you are unauthenticated vs forbidden vs redis is down" hands an attacker free
    // reconnaissance.
    throw new Error("UNAUTHORIZED");
  }
  return result.session;
}
