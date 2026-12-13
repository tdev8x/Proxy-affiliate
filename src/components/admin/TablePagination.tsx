"use client";

import Link from "next/link";

export interface TablePaginationProps {
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly prevHref: string;
  readonly nextHref: string;
  readonly shown: number;
  readonly total: number | null;
}

const itemClass = "inline-flex min-h-9 items-center rounded-lg border border-border px-3 text-[13px] font-medium";

function PageLink({ href, enabled, label }: { href: string; enabled: boolean; label: string }) {
  return enabled
    ? <Link className={itemClass + " transition-colors hover:bg-surface-raised"} href={href}>{label}</Link>
    : <span className={itemClass + " opacity-50"} aria-disabled="true">{label}</span>;
}

export function TablePagination({ hasPrev, hasNext, prevHref, nextHref, shown, total }: TablePaginationProps) {
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3 text-sm">
      <nav aria-label="Phân trang" className="flex items-center gap-2">
        <PageLink enabled={hasPrev} href={prevHref} label="Trang trước" />
        <PageLink enabled={hasNext} href={nextHref} label="Trang sau" />
      </nav>
      <p className="text-content-muted">
        Đang xem {shown} dòng{total !== null ? ` trên tổng số ${total}` : ""}.
      </p>
    </div>
  );
}
