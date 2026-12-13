"use client";

import { vietnamDateTime } from "@/lib/report-time";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";

import { RouteCopy } from "@/components/admin/RouteCopy";
import { Icon } from "@/components/admin/Icon";
import { Input } from "@/components/ui/Input";
import { DataTable } from "@/components/admin/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Toggle } from "@/components/ui/Toggle";

import { setCampaignActiveAction } from "../_actions/campaigns";
import { CampaignForm } from "./CampaignForm";

export type CampaignRowView = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly timezone: string;
  readonly startAt: Date | null;
  readonly endAt: Date | null;
  readonly fallbackUrl: string | null;
  readonly preferredTags: readonly string[];
  readonly isActive: boolean;
  readonly linkCount: number;
};

interface CampaignsPanelProps {
  readonly rows: readonly CampaignRowView[];
}

const EMPTY = "—";

function formatDate(value: Date | null): string {
  if (value === null) return EMPTY;
  return vietnamDateTime(new Date(value)).replace("T", " ") + " (VN)";
}

export function CampaignsPanel({ rows }: CampaignsPanelProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [query, setQuery] = useState("");
  const results = rows.filter((row) => [row.name, row.slug, ...row.preferredTags].join(" ").toLowerCase().includes(query.trim().toLowerCase()));
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<CampaignRowView | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  function openCreate(): void {
    setEditingRow(null);
    setDialogOpen(true);
  }

  function openEdit(row: CampaignRowView): void {
    setEditingRow(row);
    setDialogOpen(true);
  }

  async function handleToggle(id: string, isActive: boolean): Promise<void> {
    setTogglingId(id);
    try {
      const result = await setCampaignActiveAction(id, isActive);
      if (result.ok) {
        toast({
          kind: "success",
          message: isActive ? "Đã kích hoạt chiến dịch." : "Đã tắt chiến dịch.",
        });
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setTogglingId(null);
    }
  }

  const columns = [
    {
      key: "name",
      header: "Tên chiến dịch",
      sortable: true,
      render: (row: CampaignRowView) => (
        <div className="min-w-0 max-w-[16rem] max-sm:max-w-[52vw]">
          <p className="truncate font-medium" title={row.name}>{row.name}</p>
          <RouteCopy slug={row.slug} />
        </div>
      ),
    },
    {
      key: "window",
      header: "Lịch chạy",
      render: (row: CampaignRowView) => (
        <div>
          {row.startAt || row.endAt ? <>
            <p>Từ {formatDate(row.startAt)}</p>
            <p>Đến {formatDate(row.endAt)}</p>
          </> : "Không giới hạn"}
          <p className="mt-1 text-xs text-content-subtle">{row.timezone}</p>
        </div>
      ),
    },
    {
      key: "fallbackUrl",
      header: "URL dự phòng",
      render: (row: CampaignRowView) => row.fallbackUrl
        ? <span className="block max-w-44 select-all truncate" title={row.fallbackUrl}>{row.fallbackUrl}</span>
        : <span className="text-content-subtle">Mặc định</span>,
    },
    {
      key: "tags",
      header: "Thẻ",
      render: (row: CampaignRowView) => (
        <span className="flex max-w-40 flex-wrap gap-1">
          {row.preferredTags.length === 0 && <span className="text-content-subtle">—</span>}
          {row.preferredTags.map((tag) => (
            <Badge key={tag} variant="neutral">{tag}</Badge>
          ))}
        </span>
      ),
    },
    {
      key: "linkCount",
      header: "Số link",
      render: (row: CampaignRowView) => (
        <div className="text-right tabular-nums">{row.linkCount}</div>
      ),
    },
    {
      key: "isActive",
      header: "Đang bật",
      render: (row: CampaignRowView) => (
        <Toggle
          id={`campaign-toggle-${row.id}`}
          checked={row.isActive}
          onChange={(checked) => void handleToggle(row.id, checked)}
          label=""
          ariaLabel={`Bật hoặc tắt ${row.name}`}
          disabled={togglingId === row.id}
        />
      ),
    },
    {
      key: "actions",
      header: "Hành động",
      render: (row: CampaignRowView) => (
        <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>
          Sửa
        </Button>
      ),
    },
  ];

  const emptyState = (
    <EmptyState
      title="Chưa có chiến dịch"
      description="Bắt đầu bằng cách tạo chiến dịch đầu tiên."
      action={
        <Button variant="primary" onClick={openCreate}>
          Tạo chiến dịch
        </Button>
      }
    />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-content">Danh sách chiến dịch</h2>
          <p className="text-xs text-content-muted">{rows.length} chiến dịch</p>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Input type="search" aria-label="Tìm chiến dịch" className="sm:max-w-64" placeholder="Tìm tên, slug hoặc thẻ…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Button variant="primary" onClick={openCreate}>
            <Icon name="plus" /> Tạo chiến dịch
          </Button>
        </div>
      </div>
      <DataTable columns={columns} rows={results} getRowKey={(row) => row.id} emptyState={rows.length ? undefined : emptyState} />
      <CampaignForm
        open={dialogOpen}
        onClose={() => {
          setDialogOpen(false);
          setEditingRow(null);
        }}
        row={editingRow}
        onSave={() => {
          setDialogOpen(false);
          setEditingRow(null);
          router.refresh();
        }}
      />
    </div>
  );
}
