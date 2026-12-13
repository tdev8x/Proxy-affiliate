"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { requireAdmin } from "@/lib/admin/require-admin";
import { revokeAllSessions } from "@/lib/admin/session";
import { COOKIE_ADMIN_SESSION } from "@/lib/config/constants";

export async function logoutAction(): Promise<void> {
  const gate = await requireAdmin("logout");

  if (gate.ok) {
    await revokeAllSessions(gate.session.uid);
  }

  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_ADMIN_SESSION);

  redirect("/login");
}
