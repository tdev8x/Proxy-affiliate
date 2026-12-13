import "server-only";

import { cookies } from "next/headers";

import { COOKIE_ADMIN_SESSION } from "@/lib/config/constants";
import { verifySessionCookie, type AdminSession } from "@/lib/admin/session";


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

function requiresOwner(action: AdminAction): boolean {
  return action.endsWith(".write");
}

export async function requireAdmin(action: AdminAction): Promise<RequireAdminResult> {
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_ADMIN_SESSION)?.value ?? null;
  const verdict = await verifySessionCookie(raw);

  if (verdict.status === "degraded") {
    return { ok: false, reason: "degraded" };
  }
  if (verdict.status !== "ok") {
    return { ok: false, reason: "unauthenticated" };
  }

  if (requiresOwner(action) && verdict.session.role !== "OWNER") {
    return { ok: false, reason: "forbidden" };
  }

  return { ok: true, session: verdict.session };
}

export async function assertAdmin(action: AdminAction): Promise<AdminSession> {
  const result = await requireAdmin(action);
  if (!result.ok) {
    throw new Error("UNAUTHORIZED");
  }
  return result.session;
}
