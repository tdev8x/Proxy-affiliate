"use client";

import { Button } from "@/components/ui/Button";

export default function AdminError({
  error,
  reset,
}: {
  readonly error: Error & { readonly digest?: string };
  readonly reset: () => void;
}) {
  return (
    <div
      data-admin-error-boundary="1"
      className="flex flex-col items-center justify-center gap-3 rounded-card border border-border bg-surface px-6 py-16 text-center"
    >
      <h2 className="text-lg font-semibold text-content">Không tải được trang quản trị</h2>
      <p className="max-w-md text-sm text-content-muted">
        Đã xảy ra lỗi khi tải nội dung. Bảng điều khiển vẫn hoạt động — hãy thử lại.
      </p>
      {error.digest ? <p className="font-mono text-xs text-content-subtle">{error.digest}</p> : null}
      <Button onClick={() => reset()}>Thử lại</Button>
    </div>
  );
}
