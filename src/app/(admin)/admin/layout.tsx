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
  // Layer 1 — render gate. cookies() is async in Next 15. Any non-ok verdict (absent,
  // invalid, revoked, degraded) redirects to /login; no partial admin UI is ever rendered.
  const cookieStore = await cookies();
  const gate = await verifySessionCookie(cookieStore.get(COOKIE_ADMIN_SESSION)?.value ?? null);

  if (gate.status !== "ok") {
    // next is the literal /admin: the layout cannot know the per-page path here, and the
    // edge of trusting a client-supplied path is deferred to the route that does know it.
    redirect("/login?next=" + encodeURIComponent("/admin"));
  }

  // The session carries uid/role but not email, so look the email up for display.
  // A deleted user and a Postgres failure both deny. Fail closed and render no partial UI.
  // The redirect is deliberately OUTSIDE the try/catch: redirect() aborts by throwing, so
  // calling it inside would be swallowed by our own catch.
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

  // ToastProvider is a client component; it safely wraps these server-rendered children.
  return (
    <ToastProvider>
      <HtmlLang lang="vi" />
      <AdminShell email={userEmail}>{children}</AdminShell>
    </ToastProvider>
  );
}
