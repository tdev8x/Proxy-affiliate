import { redirect } from "next/navigation";
import { Brand } from "@/components/admin/Icon";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { hasSetupToken } from "@/lib/admin/setup-token";
import { getPrisma } from "@/lib/db/prisma";
import { createOwner } from "./actions";

export const dynamic = "force-dynamic";

export default async function SetupPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (!(await hasSetupToken()) || (await getPrisma().adminUser.count()) > 0) redirect("/login");
  const { error } = await searchParams;
  return (
    <main className="login-shell grid min-h-dvh place-items-center bg-surface-sunken px-4 py-10 text-content">
      <div className="w-full max-w-[460px]">
        <div className="mb-6 flex justify-center"><Brand /></div>
        <section className="rounded-2xl border border-border bg-surface p-6 shadow-2xl sm:p-8">
          <h1 className="text-2xl font-semibold tracking-tight">Tạo tài khoản quản trị</h1>
          <p className="mb-3 mt-2 text-sm text-content-muted">Mở SSH tại thư mục triển khai và lấy mã thiết lập bằng lệnh</p>
          <code className="mb-5 block select-all rounded-lg bg-surface-sunken p-3 text-xs text-accent">sudo cat runtime/web/setup-token</code>
          <form action={createOwner} className="flex flex-col gap-4">
            <Field label="Setup Token" htmlFor="token" required>
              <Input name="token" id="token" type="password" autoComplete="off" required />
            </Field>
            <Field label="Email quản trị" htmlFor="email" required>
              <Input name="email" id="email" type="email" autoComplete="username" maxLength={254} required />
            </Field>
            <Field label="Mật khẩu" htmlFor="password" hint="Ít nhất 16 ký tự và tối đa 72 byte." required>
              <Input name="password" id="password" type="password" autoComplete="new-password" minLength={16} required />
            </Field>
            <Field label="Xác nhận mật khẩu" htmlFor="confirm" required>
              <Input name="confirm" id="confirm" type="password" autoComplete="new-password" required />
            </Field>
            {error && <p role="alert" className="text-sm text-danger-onSurface">
              {error === "token" ? "Mã thiết lập không hợp lệ." : "Kiểm tra email, độ dài mật khẩu và mật khẩu xác nhận."}
            </p>}
            <Button type="submit">Tạo tài khoản Admin</Button>
          </form>
        </section>
      </div>
    </main>
  );
}
