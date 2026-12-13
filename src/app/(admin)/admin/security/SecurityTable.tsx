"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { DataTable, type DataTableColumn } from "@/components/admin/DataTable";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { EmptyState } from "@/components/ui/EmptyState";
import { useToast } from "@/components/ui/Toast";

import { securityUnblockAction } from "../_actions/security";

/**
 * Local row shape — structurally identical to SecurityGaugeRow but declared here on purpose:
 * this client component must NOT import @/lib/admin/security (server-only), not even
 * type-only, or the server module would be pulled into the client graph. It never receives or
 * renders a raw Redis key or full IP: only the opaque token and the masked label.
 */
interface SecurityRowView {
  readonly token: string;
  readonly masked: string;
  readonly window: "min" | "day";
  readonly count: number;
  readonly overLimit: boolean;
}

interface SecurityTableProps {
  readonly rows: readonly SecurityRowView[];
  readonly limits: { readonly min: number; readonly day: number };
}

export function SecurityTable({ rows, limits }: SecurityTableProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [target, setTarget] = useState<SecurityRowView | null>(null);
  const [busy, setBusy] = useState(false);

  async function confirmUnblock(): Promise<void> {
    if (target === null) return;
    setBusy(true);
    try {
      const result = await securityUnblockAction(target.token);
      if (result.ok) {
        toast({ kind: "success", message: `Đã gỡ chặn ${result.masked}.` });
        setTarget(null);
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setBusy(false);
    }
  }

  const columns: DataTableColumn<SecurityRowView>[] = [
    {
      key: "masked",
      header: "IP (che)",
      render: (row) => <span className="font-mono text-xs">{row.masked}</span>,
    },
    {
      key: "window",
      header: "Cửa sổ",
      render: (row) => <Badge variant="neutral">{row.window}</Badge>,
    },
    {
      key: "count",
      header: "Đếm",
      sortable: true,
      render: (row) => <span className="tabular-nums">{row.count}</span>,
    },
    {
      key: "limit",
      header: "Ngưỡng",
      render: (row) => <span className="tabular-nums">{limits[row.window]}</span>,
    },
    {
      key: "status",
      header: "Trạng thái",
      render: (row) => (
        <Badge variant={row.overLimit ? "danger" : "ok"}>
          {row.overLimit ? "Vượt ngưỡng" : "Trong ngưỡng"}
        </Badge>
      ),
    },
    {
      key: "actions",
      header: "Hành động",
      render: (row) => (
        <Button variant="danger" size="sm" onClick={() => setTarget(row)}>
          Gỡ chặn
        </Button>
      ),
    },
  ];

  const emptyState = (
    <EmptyState title="Không có bộ đếm IP nào đang hoạt động." />
  );

  return (
    <>
      <DataTable
        columns={columns}
        rows={rows}
        getRowKey={(row) => row.token}
        emptyState={emptyState}
      />

      <Dialog
        open={target !== null}
        onClose={() => setTarget(null)}
        title="Gỡ chặn IP"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setTarget(null)} disabled={busy}>
              Hủy
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void confirmUnblock()}>
              Gỡ chặn
            </Button>
          </div>
        }
      >
        {target !== null ? (
          <div className="space-y-2">
            <p>
              Gỡ chặn bộ đếm <span className="font-mono text-xs">{target.masked}</span> (cửa sổ{" "}
              <span className="font-mono text-xs">{target.window}</span>)?
            </p>
            <p className="text-xs text-content-muted">
              Bộ đếm sẽ được xóa khỏi RAM; giới hạn sẽ tính lại từ đầu cho IP này.
            </p>
          </div>
        ) : null}
      </Dialog>
    </>
  );
}
