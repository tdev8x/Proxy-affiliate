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

export const metadata: Metadata = {
  title: "Pryx Aff — Bảng điều khiển",
  description:
    "Bảng điều khiển quản trị Pryx Aff — vận hành, phân tích và giám sát hệ thống affiliate.",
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

  return (
    <ToastProvider>
      <HtmlLang lang="vi" />
      <AdminShell email={userEmail}>{children}</AdminShell>
    </ToastProvider>
  );
}
