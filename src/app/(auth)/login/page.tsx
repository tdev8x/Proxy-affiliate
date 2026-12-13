import Link from "next/link";
import { hasSetupToken } from "@/lib/admin/setup-token";
import { cookies } from "next/headers";
import { Brand, Icon } from "@/components/admin/Icon";

import { COOKIE_ADMIN_LAST_EMAIL } from "@/lib/config/constants";
import { LoginForm } from "./LoginForm";
import { sanitizeNext } from "./next-path";

export const dynamic = "force-dynamic";


export default async function LoginPage({
  searchParams,
}: {
  readonly searchParams: Promise<{ readonly next?: string }>;
}) {
  const { next: rawNext } = await searchParams;
  const next = sanitizeNext(typeof rawNext === "string" ? rawNext : "");

  const setupAvailable = await hasSetupToken().catch(() => false);
  const cookieStore = await cookies();
  const raw = cookieStore.get(COOKIE_ADMIN_LAST_EMAIL)?.value ?? null;
  let defaultEmail = "";
  if (raw !== null) {
    try {
      defaultEmail = decodeURIComponent(raw);
    } catch {
      defaultEmail = "";
    }
  }

  return (
    <main className="login-shell grid min-h-dvh place-items-center bg-surface-sunken px-4 py-10 text-content">
      <div className="w-full max-w-[420px]">
        <div className="mb-7 flex justify-center"><Brand /></div>
        <section className="rounded-2xl border border-border bg-surface p-6 shadow-2xl sm:p-8">
          <h1 className="text-2xl font-semibold tracking-tight">Đăng nhập quản trị</h1>
          <p className="mb-7 mt-2 text-sm leading-6 text-content-muted">Quản lý chiến dịch và lưu lượng affiliate.</p>
          <LoginForm next={next} defaultEmail={defaultEmail} />
          {setupAvailable && <Link href="/setup" className="mt-5 block text-center text-sm text-accent hover:underline">Thiết lập tài khoản đầu tiên</Link>}
        </section>
        <a href="https://tdev.ovh" target="_blank" rel="noopener noreferrer"
          className="mt-6 flex items-center justify-center gap-2 text-xs text-content-muted transition-colors hover:text-accent">
          <Icon name="security" size={15} /> Proxy affiliate - TDev Team
        </a>
      </div>
    </main>
  );
}
