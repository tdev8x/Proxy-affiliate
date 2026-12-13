"use client";

import { DataTable, type DataTableColumn } from "@/components/admin/DataTable";
import { HashChip } from "@/components/admin/HashChip";

/**
 * Client wrapper for the visitors table. The RSC page cannot pass `render` functions across
 * the Server/Client boundary (functions are not serialisable), so the column definitions live
 * here in a client module. The page passes only serialisable row data.
 */

export interface VisitorRow {
  readonly id: string;
  readonly visitorKey: string;
  readonly clickCount: number;
  readonly recentLinkIds: string[];
  readonly firstSeenAt: Date;
  readonly lastSeenAt: Date;
}

export interface VisitorsTableProps {
  readonly rows: readonly VisitorRow[];
}

const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const columns: DataTableColumn<VisitorRow>[] = [
  {
    key: "id",
    header: "ID",
    // id is a real cuid, NOT an anonymised hash: render the full value in monospace.
    render: (row) => <span className="font-mono text-xs">{row.id}</span>,
  },
  {
    key: "visitorKey",
    header: "Visitor (hash)",
    // visitorKey is the only HMAC digest on this page, so it is the only HashChip here.
    render: (row) => <HashChip value={row.visitorKey} />,
  },
  {
    key: "clickCount",
    header: "Số click",
    render: (row) => row.clickCount,
  },
  {
    key: "recentLinkIds",
    header: "Link gần nhất",
    // recentLinkIds entries are real link cuids, NOT hashes: full value in monospace.
    render: (row) => {
      const latest = row.recentLinkIds[0];
      return latest === undefined ? (
        <span className="text-content-subtle">—</span>
      ) : (
        <span className="font-mono text-xs">{latest}</span>
      );
    },
  },
  {
    key: "firstSeenAt",
    header: "Lần đầu",
    render: (row) => (
      <span className="text-xs text-content-muted">{dateFormatter.format(row.firstSeenAt)}</span>
    ),
  },
  {
    key: "lastSeenAt",
    header: "Gần nhất",
    sortable: true,
    render: (row) => (
      <span className="text-xs text-content-muted">{dateFormatter.format(row.lastSeenAt)}</span>
    ),
  },
];

export function VisitorsTable({ rows }: VisitorsTableProps) {
  return <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} />;
}
