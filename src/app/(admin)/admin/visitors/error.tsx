"use client";

import { Button } from "@/components/ui/Button";

export default function VisitorsError({
  error,
  reset,
}: {
  readonly error: Error;
  readonly reset: () => void;
}) {
  // A heavy /admin/visitors query can fail on its own without taking the dashboard shell down:
  // this boundary only replaces the page segment, keeping the Sidebar/Topbar intact.
  return (
    <div className="flex flex-col items-center justify-center gap-3 rounded-card border border-border bg-surface px-6 py-16 text-center">
      <h2 className="text-lg font-semibold text-content">Không tải được danh sách khách truy cập</h2>
      <p className="max-w-md text-sm text-content-muted">
        Truy vấn có thể đã thất bại. Bảng điều khiển vẫn hoạt động — hãy thử lại.
      </p>
      <p className="max-w-lg break-words font-mono text-xs text-content-subtle">{error.message}</p>
      <Button onClick={() => reset()}>Thử lại</Button>
    </div>
  );
}
