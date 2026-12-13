"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/components/ui/Toast";
import type { PlatformProvider, PlatformProfileView } from "@/lib/admin/platforms";

import { platformSetEnabledAction, platformSetWeightAction } from "../../_actions/platforms";

const PROVIDER_LABELS: Record<PlatformProvider, string> = {
  SHOPEE: "Shopee",
  LAZADA: "Lazada",
  TIKTOK_SHOP: "TikTok Shop",
  OTHER: "Khác",
};

interface PlatformsPanelProps {
  readonly rows: readonly PlatformProfileView[];
}

type Pending =
  | { readonly provider: PlatformProvider; readonly kind: "enabled" | "weight" }
  | null;

const ERR_VALUE = "Giá trị không hợp lệ.";

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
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

export function PlatformsPanel({ rows }: PlatformsPanelProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [pending, setPending] = useState<Pending>(null);
  const initialDrafts = Object.fromEntries(
    rows.map((row) => [row.provider, String(row.trafficWeight)]),
  ) as Record<PlatformProvider, string>;
  const [drafts, setDrafts] = useState<Record<PlatformProvider, string>>(initialDrafts);

  function draftValue(row: PlatformProfileView): string {
    return drafts[row.provider] ?? String(row.trafficWeight);
  }

  async function handleToggle(row: PlatformProfileView, next: boolean): Promise<void> {
    setPending({ provider: row.provider, kind: "enabled" });
    try {
      const result = await platformSetEnabledAction(row.provider, next);
      if (result.ok) {
        toast({ kind: "success", message: next ? "Đã bật nền tảng." : "Đã tắt nền tảng." });
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setPending(null);
    }
  }

  async function handleSaveWeight(row: PlatformProfileView): Promise<void> {
    const raw = (drafts[row.provider] ?? String(row.trafficWeight)).trim();
    const parsed = Number(raw);
    if (raw === "" || !Number.isFinite(parsed)) {
      toast({ kind: "error", message: ERR_VALUE });
      return;
    }
    setPending({ provider: row.provider, kind: "weight" });
    try {
      const result = await platformSetWeightAction(row.provider, parsed);
      if (result.ok) {
        setDrafts((prev) => ({ ...prev, [row.provider]: String(parsed) }));
        toast({ kind: "success", message: "Đã lưu trọng số." });
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="space-y-4">
      <div className="overflow-x-auto rounded-card border border-border bg-surface">
      <table className="responsive-table w-full whitespace-nowrap text-left text-sm">
        <thead>
          <tr>
            <th
              scope="col"
              className="border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-wide text-content-muted"
            >
              Nền tảng
            </th>
            <th
              scope="col"
              className="border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-wide text-content-muted"
            >
              Kích hoạt
            </th>
            <th
              scope="col"
              className="border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-wide text-content-muted"
            >
              Trọng số lưu lượng
            </th>
            <th
              scope="col"
              className="border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-wide text-content-muted text-right"
            >
              Cập nhật lúc
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const rowBusy = pending !== null && pending.provider === row.provider;
            return (
              <tr
                key={row.provider}
                className="border-b border-border hover:bg-surface-sunken transition-colors last:border-b-0"
              >
                <td data-label="Nền tảng" className="px-4 py-3 align-middle font-semibold text-content">
                  {PROVIDER_LABELS[row.provider]}
                </td>
                <td data-label="Kích hoạt" className="px-4 py-3 align-middle">
                  <Toggle
                    id={`platform-toggle-${row.provider}`}
                    checked={row.isEnabled}
                    onChange={(checked) => void handleToggle(row, checked)}
                    ariaLabel={`Kích hoạt ${PROVIDER_LABELS[row.provider]}`}
                    label={row.isEnabled ? "Đang bật" : "Đã tắt"}
                    disabled={rowBusy}
                  />
                </td>
                <td data-label="Trọng số" className="px-4 py-3 align-middle">
                  <div className="flex items-center gap-2">
                    <div className="w-24 sm:w-28">
                      <Input
                        type="number"
                        aria-label={`Trọng số ${PROVIDER_LABELS[row.provider]}`}
                        min="0"
                        max="10000"
                        step="1"
                        className="text-right tabular-nums"
                        value={draftValue(row)}
                        onChange={(event) =>
                          setDrafts((prev) => ({ ...prev, [row.provider]: event.target.value }))
                        }
                        disabled={rowBusy}
                      />
                    </div>
                    <Button
                      type="button"
                      aria-label={`Lưu trọng số ${PROVIDER_LABELS[row.provider]}`}
                      variant="ghost"
                      size="sm"
                      disabled={rowBusy}
                      loading={rowBusy && pending?.kind === "weight"}
                      onClick={() => void handleSaveWeight(row)}
                    >
                      Lưu
                    </Button>
                  </div>
                </td>
                <td data-label="Cập nhật lúc" className="px-4 py-3 align-middle text-content-muted text-right tabular-nums">
                  {formatTimestamp(row.updatedAt)}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      <p className="text-xs text-content-muted">
        Khi bật chia lưu lượng, hai nền tảng đủ điều kiện có trọng số 3 và 1 sẽ nhận khoảng 75% và 25%
        số lượt nếu chỉ có hai nền tảng đó. Tắt nền tảng vẫn giữ lại trọng số đã lưu.
      </p>
    </div>
  );
}
