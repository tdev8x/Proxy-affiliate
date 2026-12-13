"use client";

import { DataTable, type DataTableColumn } from "@/components/admin/DataTable";
import { HashChip } from "@/components/admin/HashChip";
import { StatusBadge, type ClickStage, type RejectReason } from "@/components/admin/StatusBadge";

/**
 * Client wrapper for the logs table. The RSC page cannot pass `render` functions across the
 * Server/Client boundary (functions are not serialisable), so the column definitions live
 * here in a client module. The page passes only serialisable row data.
 */

export interface LogRow {
  readonly id: string;
  readonly linkId: string | null;
  readonly visitorSessionId: string | null;
  readonly stage: ClickStage;
  readonly isValid: boolean;
  readonly rejectReason: RejectReason;
  readonly ipHash: string;
  readonly countryCode: string | null;
  readonly createdAt: Date;
  readonly campaign: { readonly slug: string } | null;
}

export interface LogsTableProps {
  readonly rows: readonly LogRow[];
}

const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function dash(value: string | null): string {
  return value === null || value === "" ? "—" : value;
}

const columns: DataTableColumn<LogRow>[] = [
  {
    key: "id",
    header: "ID",
    render: (row) => <span className="font-mono text-xs" title={row.id}>{row.id.slice(0, 8)}…</span>,
  },
  {
    key: "campaign",
    header: "Chiến dịch",
    render: (row) => dash(row.campaign?.slug ?? null),
  },
  {
    key: "linkId",
    header: "Link",
    render: (row) => (row.linkId ? <code className="text-xs">{row.linkId.slice(0, 8)}…</code> : "—"),
  },
  {
    key: "visitorSessionId",
    header: "Phiên",
    render: (row) => (row.visitorSessionId ? <code className="text-xs">{row.visitorSessionId.slice(0, 8)}…</code> : "—"),
  },
  {
    key: "status",
    header: "Trạng thái",
    render: (row) => (
      <StatusBadge isValid={row.isValid} stage={row.stage} rejectReason={row.rejectReason} />
    ),
  },
  {
    key: "countryCode",
    header: "Quốc gia",
    render: (row) => dash(row.countryCode),
  },
  {
    key: "ipHash",
    header: "IP (hash)",
    render: (row) => <HashChip value={row.ipHash} />,
  },
  {
    key: "createdAt",
    header: "Thời gian",
    sortable: true,
    render: (row) => (
      <span className="text-xs text-content-muted">{dateFormatter.format(row.createdAt)}</span>
    ),
  },
];

export function LogsTable({ rows }: LogsTableProps) {
  return <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} />;
}
