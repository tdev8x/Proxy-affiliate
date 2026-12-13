"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { requireAdmin } from "@/lib/admin/require-admin";
import { revokeAllSessions } from "@/lib/admin/session";
import { COOKIE_ADMIN_SESSION } from "@/lib/config/constants";

/**
 * Logout Server Action.
 *
 * We ask requireAdmin for the session, but a "degraded" result is NOT a reason to stop: a
 * user must always be able to clear their own cookie even when Redis is down. Only a
 * confirmed session triggers the revocation bump.
 *
 * The INCR runs before the cookie is cleared so a failed INCR still leaves the caller able
 * to clear the cookie, and a successful INCR guarantees any surviving cookie is dead on its
 * next verify — there is no detached-but-valid window. The boolean result is intentionally
 * ignored and nothing is logged.
 */
export async function logoutAction(): Promise<void> {
  const gate = await requireAdmin("logout");

  if (gate.ok) {
    await revokeAllSessions(gate.session.uid);
  }

  // Clear the session cookie; aff_last_email is kept so the next login still pre-fills.
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_ADMIN_SESSION);

  redirect("/login");
}
