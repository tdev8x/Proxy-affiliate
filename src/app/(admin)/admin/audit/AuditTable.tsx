"use client";

import { DataTable, type DataTableColumn } from "@/components/admin/DataTable";
import { JsonDiff } from "./JsonDiff";

/**
 * Client wrapper for the audit table. The RSC page cannot pass `render` functions across the
 * Server/Client boundary (functions are not serialisable), so the column definitions live
 * here in a client module. The page passes only serialisable row data.
 */

export interface AuditRow {
  readonly id: string;
  readonly actorEmail: string;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly beforeJson: unknown;
  readonly afterJson: unknown;
  readonly createdAt: Date;
}

export interface AuditTableProps {
  readonly rows: readonly AuditRow[];
}

const dateFormatter = new Intl.DateTimeFormat("vi-VN", {
  timeZone: "Asia/Ho_Chi_Minh",
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

const ACTION_LABELS: Record<string, string> = {
  "campaign.create": "Tạo chiến dịch",
  "campaign.update": "Cập nhật chiến dịch",
  "campaign.activate": "Kích hoạt chiến dịch",
  "campaign.archive": "Lưu trữ chiến dịch",
  "link.create": "Tạo liên kết",
  "link.update": "Cập nhật liên kết",
  "link.activate": "Kích hoạt liên kết",
  "link.deactivate": "Vô hiệu hóa liên kết",
  "link.archive": "Lưu trữ liên kết",
  "link.restore": "Phục hồi liên kết",
  "platform.enable": "Bật nền tảng",
  "platform.disable": "Tắt nền tảng",
  "platform.weight.update": "Cập nhật trọng số nền tảng",
};

const ENTITY_TYPE_LABELS: Record<string, string> = {
  Campaign: "Chiến dịch",
  AffiliateLink: "Liên kết",
  PlatformProfile: "Nền tảng",
};

const columns: DataTableColumn<AuditRow>[] = [
  {
    key: "createdAt",
    header: "Thời gian",
    render: (row) => (
      <span className="text-xs text-content-muted">{dateFormatter.format(row.createdAt)}</span>
    ),
  },
  {
    key: "actorEmail",
    header: "Người thực hiện",
    render: (row) => (
      <span className="font-mono text-xs text-content-muted">{row.actorEmail}</span>
    ),
  },
  {
    key: "action",
    header: "Hành động",
    render: (row) => (
      <span className="text-xs text-content-muted">{ACTION_LABELS[row.action] ?? row.action}</span>
    ),
  },
  {
    key: "entityType",
    header: "Đối tượng",
    render: (row) => (
      <span className="flex items-center gap-2 text-xs text-content-muted">
        <span>{ENTITY_TYPE_LABELS[row.entityType] ?? row.entityType}</span>
        {row.entityId === null ? (
          <span className="text-content-subtle">—</span>
        ) : (
          // entityId is a real cuid, NOT an anonymised hash: render the full value in
          // monospace (like the id column in LogsTable), never via HashChip.
          <span className="font-mono">{row.entityId}</span>
        )}
      </span>
    ),
  },
  {
    key: "changes",
    header: "Thay đổi",
    render: (row) => <JsonDiff before={row.beforeJson} after={row.afterJson} />,
  },
];

export function AuditTable({ rows }: AuditTableProps) {
  return <DataTable columns={columns} rows={rows} getRowKey={(row) => row.id} />;
}
