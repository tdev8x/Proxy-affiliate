import Link from "next/link";

import { HtmlLang } from "@/components/admin/HtmlLang";

export default function NotFound() {
  return (
    <div
      data-admin-not-found="1"
      className="flex min-h-screen items-center justify-center bg-surface-sunken px-4 text-content"
    >
      <HtmlLang lang="vi" />
      <main className="flex max-w-md flex-col items-center gap-4 text-center">
        <h1 className="text-2xl font-semibold">Không tìm thấy trang</h1>
        <p className="text-sm text-content-muted">
          Đường dẫn này không tồn tại hoặc đã bị di chuyển.
        </p>
        <Link
          href="/admin"
          className="inline-flex h-10 items-center justify-center rounded-card bg-accent px-4 text-sm font-medium text-accent-onAccent transition-colors hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          Về trang tổng quan
        </Link>
      </main>
    </div>
  );
}
