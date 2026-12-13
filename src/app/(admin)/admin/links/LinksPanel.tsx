"use client";

import { vietnamDateTime } from "@/lib/report-time";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useToast } from "@/components/ui/Toast";
import type { LinkRole, ProviderType } from "@prisma/client";

import { RouteCopy } from "@/components/admin/RouteCopy";
import { Icon } from "@/components/admin/Icon";
import { Input } from "@/components/ui/Input";
import { DataTable } from "@/components/admin/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { Select } from "@/components/ui/Select";
import { Toggle } from "@/components/ui/Toggle";

import { linkSetActiveAction, linkSetArchivedAction } from "../_actions/links";
import { LinkForm } from "./LinkForm";

export type CampaignOption = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
};

export type LinkRowView = {
  readonly id: string;
  readonly campaignId: string;
  readonly campaignSlug: string;
  readonly label: string;
  readonly destinationUrl: string;
  readonly provider: ProviderType;
  readonly countryCode: string | null;
  readonly weight: number;
  readonly isActive: boolean;
  readonly role: LinkRole;
  readonly tags: readonly string[];
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
};

interface LinksPanelProps {
  readonly rows: readonly LinkRowView[];
  readonly campaigns: readonly CampaignOption[];
}

const EMPTY = "—";

const PROVIDER_LABELS: Record<ProviderType, string> = {
  SHOPEE: "Shopee",
  LAZADA: "Lazada",
  TIKTOK_SHOP: "TikTok Shop",
  OTHER: "Khác",
};

function formatDate(value: Date | null): string {
  if (value === null) return EMPTY;
  return vietnamDateTime(new Date(value)).replace("T", " ") + " (VN)";
}

export function LinksPanel({ rows, campaigns }: LinksPanelProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<LinkRowView | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [archivingId, setArchivingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");

  function openCreate(): void {
    setEditingRow(null);
    setDialogOpen(true);
  }

  function openEdit(row: LinkRowView): void {
    setEditingRow(row);
    setDialogOpen(true);
  }

  async function handleToggle(id: string, isActive: boolean): Promise<void> {
    setTogglingId(id);
    try {
      const result = await linkSetActiveAction(id, isActive);
      if (result.ok) {
        toast({
          kind: "success",
          message: isActive ? "Đã kích hoạt link." : "Đã tắt link.",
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

  async function handleArchive(row: LinkRowView): Promise<void> {
    const archiving = row.archivedAt === null;
    setArchivingId(row.id);
    try {
      const result = await linkSetArchivedAction(row.id, archiving);
      if (result.ok) {
        toast({
          kind: "success",
          message: archiving ? "Đã lưu trữ link." : "Đã khôi phục link.",
        });
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setArchivingId(null);
    }
  }

  const search = query.trim().toLowerCase();
  const filteredRows = rows.filter((row) => (!filter || row.campaignId === filter) &&
    (!search || [row.label, row.destinationUrl, row.campaignSlug, PROVIDER_LABELS[row.provider], row.countryCode ?? "Dùng chung", ...row.tags].join(" ").toLowerCase().includes(search)));

  const columns = [
    {
      key: "label",
      header: "Liên kết / URL đích",
      sortable: true,
      render: (row: LinkRowView) => (
        <div className="max-w-[min(24vw,20rem)] max-sm:max-w-[52vw]">
          <p className="truncate font-medium" title={row.label}>{row.label}</p>
          <p className="mt-1 select-all truncate text-xs text-content-muted" title={row.destinationUrl}>{row.destinationUrl}</p>
          {row.tags.length > 0 && <p className="mt-1 truncate text-xs text-content-subtle" title={row.tags.join(", ")}>{row.tags.map((tag) => "#" + tag).join(" ")}</p>}
        </div>
      ),
    },
    {
      key: "campaignSlug",
      header: "Chiến dịch",
      sortable: true,
      render: (row: LinkRowView) => <RouteCopy slug={row.campaignSlug} />,
    },
    {
      key: "provider",
      header: "Nền tảng / Vai trò / Quốc gia",
      sortable: true,
      render: (row: LinkRowView) => (
        <div>
          <p className="font-medium">{PROVIDER_LABELS[row.provider]}</p>
          <span className="text-xs text-content-subtle">{row.role === "HUB" ? "Hub" : "Deal"} · {row.countryCode ?? "Dùng chung"}</span>
        </div>
      ),
    },
    {
      key: "weight",
      header: "Trọng số",
      sortable: true,
      render: (row: LinkRowView) => <span className={row.weight === 0 ? "text-warn" : "tabular-nums"}>{row.weight}</span>,
    },
    {
      key: "isActive",
      header: "Đang bật",
      render: (row: LinkRowView) => (
        <div className="space-y-1">
          <Toggle id={`link-toggle-${row.id}`} checked={row.isActive}
            onChange={(checked) => void handleToggle(row.id, checked)} label=""
            ariaLabel={`Bật hoặc tắt ${row.label}`} disabled={togglingId === row.id} />
          {row.archivedAt && <div title={formatDate(row.archivedAt)}><Badge variant="warn">Đã lưu trữ</Badge></div>}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Hành động",
      render: (row: LinkRowView) => (
        <div className="flex items-center gap-1">
          <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>
            Sửa
          </Button>
          <Button
            variant="ghost"
            size="sm"
            disabled={archivingId === row.id}
            onClick={() => void handleArchive(row)}
          >
            {row.archivedAt === null ? "Lưu trữ" : "Khôi phục"}
          </Button>
        </div>
      ),
    },
  ];

  const emptyState =
    rows.length === 0 ? (
      <EmptyState
        title="Chưa có liên kết"
        description="Thêm liên kết đích cho chiến dịch đầu tiên."
        action={
          <Button variant="primary" onClick={openCreate}>
            <Icon name="plus" /> Tạo liên kết
          </Button>
        }
      />
    ) : undefined;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 basis-full flex-wrap items-center gap-3 sm:flex-1">
          <Input type="search" aria-label="Tìm liên kết" className="sm:max-w-64" placeholder="Tìm liên kết, URL, nền tảng, quốc gia…" value={query} onChange={(e) => setQuery(e.target.value)} />
          <Select
            className="sm:max-w-56"
            aria-label="Lọc theo chiến dịch"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="">Tất cả chiến dịch</option>
            {campaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.slug} — {campaign.name}
              </option>
            ))}
          </Select>
          <span className="whitespace-nowrap text-xs text-content-muted" aria-live="polite">{filteredRows.length} liên kết</span>
        </div>
        <Button variant="primary" onClick={openCreate}>
          <Icon name="plus" /> Tạo liên kết
        </Button>
      </div>
      <DataTable
        columns={columns}
        rows={filteredRows}
        getRowKey={(row) => row.id}
        emptyState={emptyState}
      />
      <LinkForm
        open={dialogOpen}
        onClose={() => {
          setDialogOpen(false);
          setEditingRow(null);
        }}
        row={editingRow}
        campaigns={campaigns}
        defaultCampaignId={filter}
        onSave={() => {
          setDialogOpen(false);
          setEditingRow(null);
          router.refresh();
        }}
      />
    </div>
  );
}
