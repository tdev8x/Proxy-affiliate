import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";

import { HtmlLang } from "@/components/admin/HtmlLang";
import { AdminShell } from "@/components/admin/Topbar";
import { ToastProvider } from "@/components/ui/Toast";
import { verifySessionCookie } from "@/lib/admin/session";
import { COOKIE_ADMIN_SESSION } from "@/lib/config/constants";
import { getPrisma } from "@/lib/db/prisma";
import { getEnv } from "@/lib/config/env";

export const metadata: Metadata = {
  title: "Proxy Affiliate — Bảng điều khiển",
  description:
    "Bảng điều khiển quản trị Proxy Affiliate — vận hành, phân tích và giám sát hệ thống affiliate.",
};

export default async function AdminLayout({ children }: { children: ReactNode }) {
  const cookieStore = await cookies();
  const gate = await verifySessionCookie(cookieStore.get(COOKIE_ADMIN_SESSION)?.value ?? null);

  if (gate.status !== "ok") {
    redirect("/login?next=" + encodeURIComponent("/admin"));
  }

  let userEmail: string | null = null;
  try {
    const user = await getPrisma().adminUser.findUnique({
      where: { id: gate.session.uid },
      select: { email: true },
    });
    userEmail = user === null ? null : user.email;
  } catch {
    userEmail = null;
  }

  if (userEmail === null) {
    redirect("/login?next=" + encodeURIComponent("/admin"));
  }

  const base = new URL(getEnv().APP_BASE_URL);
  return (
    <ToastProvider>
      <HtmlLang lang="vi" />
      <AdminShell email={userEmail} publicOrigin={base.protocol === "https:" ? base.origin : ""}>{children}</AdminShell>
    </ToastProvider>
  );
}
