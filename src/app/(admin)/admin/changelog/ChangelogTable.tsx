"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { DataTable, type DataTableColumn } from "@/components/admin/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";

import { changelogDeleteAction, changelogPublishAction } from "../_actions/changelog";
import { ChangelogEditor } from "./ChangelogEditor";

/**
 * Local row shape — declared here on purpose: this client component must NOT import
 * @/lib/admin/changelog (server-only), not even type-only, or the server module would be
 * pulled into the client graph. The page passes plain serialized rows (ISO date strings).
 */
export interface ChangelogRowView {
  readonly id: string;
  readonly title: string;
  readonly bodyHtml: string;
  readonly sanitizedAtIso: string | null;
  readonly isPublished: boolean;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
}

interface ChangelogTableProps {
  readonly rows: readonly ChangelogRowView[];
}

const DELETE_WARNING =
  "Xóa vĩnh viễn bản ghi changelog này? Hành động không thể hoàn tác.";

const EMPTY = "—";

function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso === "" ? EMPTY : iso;
  }
  return date.toLocaleString("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ChangelogTable({ rows }: ChangelogTableProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editingRow, setEditingRow] = useState<ChangelogRowView | null>(null);
  const [publishingId, setPublishingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<ChangelogRowView | null>(null);
  const [deleting, setDeleting] = useState(false);

  function openCreate(): void {
    setEditingRow(null);
    setEditorOpen(true);
  }

  function openEdit(row: ChangelogRowView): void {
    setEditingRow(row);
    setEditorOpen(true);
  }

  function closeEditor(): void {
    setEditorOpen(false);
    setEditingRow(null);
  }

  async function handlePublishToggle(row: ChangelogRowView): Promise<void> {
    setPublishingId(row.id);
    try {
      const result = await changelogPublishAction(row.id, !row.isPublished);
      if (result.ok) {
        toast({
          kind: "success",
          message: row.isPublished ? "Đã gỡ xuất bản." : "Đã xuất bản bản ghi.",
        });
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setPublishingId(null);
    }
  }

  async function confirmDelete(): Promise<void> {
    if (deleteTarget === null) return;
    setDeleting(true);
    try {
      const result = await changelogDeleteAction(deleteTarget.id);
      if (result.ok) {
        toast({ kind: "success", message: "Đã xóa bản ghi changelog." });
        setDeleteTarget(null);
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setDeleting(false);
    }
  }

  const columns: DataTableColumn<ChangelogRowView>[] = [
    {
      key: "title",
      header: "Tiêu đề",
      sortable: true,
      render: (row) => <span className="font-medium">{row.title}</span>,
    },
    {
      key: "status",
      header: "Trạng thái",
      render: (row) => (
        <Badge variant={row.isPublished ? "ok" : "neutral"}>
          {row.isPublished ? "Đã xuất bản" : "Nháp"}
        </Badge>
      ),
    },
    {
      key: "createdAtIso",
      header: "Tạo lúc",
      sortable: true,
      render: (row) => (
        <span className="tabular-nums text-content-muted">{formatDateTime(row.createdAtIso)}</span>
      ),
    },
    {
      key: "actions",
      header: "Hành động",
      render: (row) => {
        const busy = publishingId === row.id;
        return (
          <div className="flex items-center gap-2">
            <Button variant="ghost" size="sm" onClick={() => openEdit(row)}>
              Sửa
            </Button>
            <Button
              variant="ghost"
              size="sm"
              loading={busy}
              disabled={busy}
              onClick={() => void handlePublishToggle(row)}
            >
              {row.isPublished ? "Gỡ xuất bản" : "Xuất bản"}
            </Button>
            <Button variant="danger" size="sm" onClick={() => setDeleteTarget(row)}>
              Xóa
            </Button>
          </div>
        );
      },
    },
  ];

  const emptyState = (
    <EmptyState
      title="Chưa có thông báo"
      description="Bắt đầu bằng cách tạo thông báo công khai đầu tiên."
      action={
        <Button variant="primary" onClick={openCreate}>
          Tạo thông báo
        </Button>
      }
    />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-content">Danh sách thông báo</h2>
          <p className="text-xs text-content-muted">{rows.length} bản ghi</p>
        </div>
        <Button variant="primary" onClick={openCreate}>
          Tạo thông báo
        </Button>
      </div>

      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.id}
        emptyState={emptyState}
      />

      <ChangelogEditor
        open={editorOpen}
        row={editingRow}
        onClose={closeEditor}
        onSaved={() => {
          closeEditor();
          router.refresh();
        }}
      />

      <Dialog
        open={deleteTarget !== null}
        onClose={() => {
          if (!deleting) setDeleteTarget(null);
        }}
        title="Xóa thông báo"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setDeleteTarget(null)} disabled={deleting}>
              Hủy
            </Button>
            <Button variant="danger" loading={deleting} onClick={() => void confirmDelete()}>
              Xóa
            </Button>
          </div>
        }
      >
        {deleteTarget !== null ? (
          <div className="space-y-2">
            <p>{DELETE_WARNING}</p>
            <p className="break-words text-sm text-content-muted">{deleteTarget.title}</p>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
