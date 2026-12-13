"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Dialog } from "@/components/ui/Dialog";
import { useToast } from "@/components/ui/Toast";

import {
  applyMaintenanceAction,
  previewMaintenanceAction,
  syncSettingsCacheAction,
} from "../_actions/maintenance";

// Types are derived from the Server Action signatures, so a Client Component never imports
// src/lib/analytics/* (which is server-only) or duplicates the contract by hand.
type PreviewResult = Extract<
  Awaited<ReturnType<typeof previewMaintenanceAction>>,
  { ok: true }
>["preview"];
type ApplyResult = Extract<Awaited<ReturnType<typeof applyMaintenanceAction>>, { ok: true }>["result"];
type SyncResult = Extract<Awaited<ReturnType<typeof syncSettingsCacheAction>>, { ok: true }>["sync"];

const FALLBACK_PREVIEW_ERROR = "Không đọc được trạng thái bảo trì.";
const FALLBACK_APPLY_ERROR = "Không áp dụng được bảo trì.";
const FALLBACK_SYNC_ERROR = "Không đồng bộ được bộ đệm cấu hình.";

function DefinitionRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-content-muted">{label}</dt>
      <dd className="tabular-nums text-content">{value}</dd>
    </>
  );
}

export function MaintenancePanel() {
  const router = useRouter();
  const { toast } = useToast();

  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [syncing, setSyncing] = useState(false);

  const canApply =
    preview !== null &&
    (preview.retention.candidateDays.length > 0 || preview.rollup.rowsWouldWrite > 0);

  async function handlePreview(): Promise<void> {
    setPreviewing(true);
    try {
      const result = await previewMaintenanceAction();
      if (result.ok) {
        setPreview(result.preview);
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: FALLBACK_PREVIEW_ERROR });
    } finally {
      setPreviewing(false);
    }
  }

  async function handleApply(): Promise<void> {
    setApplying(true);
    try {
      const result: Awaited<ReturnType<typeof applyMaintenanceAction>> =
        await applyMaintenanceAction();
      if (result.ok) {
        const applied: ApplyResult = result.result;
        toast({
          kind: "success",
          message:
            `Đã ghi ${applied.rollupRowsWritten} dòng DailyStat qua ${applied.rollupDays} ngày; ` +
            `đã xoá ${applied.retentionDeletedClicks} ClickLog thuộc ${applied.retentionDeletedDays.length} ngày ` +
            `và ${applied.retentionDeletedRejectKeys} khoá reject.`,
        });
        // The stored preview now describes a state that no longer exists.
        setPreview(null);
        setConfirmOpen(false);
        router.refresh();
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: FALLBACK_APPLY_ERROR });
    } finally {
      setApplying(false);
    }
  }

  async function handleSync(): Promise<void> {
    setSyncing(true);
    try {
      const result: Awaited<ReturnType<typeof syncSettingsCacheAction>> =
        await syncSettingsCacheAction();
      if (result.ok) {
        const synced: SyncResult = result.sync;
        toast({
          kind: "success",
          message: `Đã làm mới ${synced.keysInvalidated} khoá cấu hình. Phiên bản hiện tại: ${synced.version}.`,
        });
      } else {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: FALLBACK_SYNC_ERROR });
    } finally {
      setSyncing(false);
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader>
          <h2 className="text-sm font-semibold text-content">Lưu trữ nhật ký</h2>
        </CardHeader>
        <CardBody>
          <p className="text-sm text-content-muted">
            Thao tác gồm hai bước chạy đúng thứ tự: (1) gộp ClickLog theo ngày UTC vào bảng
            DailyStat; (2) xoá ClickLog cũ hơn ngưỡng lưu trữ <code>CLICK_LOG_RETENTION_DAYS</code>.
            Bước 2 chỉ xoá những ngày đã được gộp ở bước 1 — dữ liệu chưa gộp sẽ được giữ lại.
            Bucket reject (<code>linkId = null</code>) không bao giờ bị xoá.
          </p>

          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button variant="ghost" loading={previewing} onClick={handlePreview}>
              Xem trước
            </Button>
            <Button
              variant="danger"
              disabled={!canApply}
              onClick={() => setConfirmOpen(true)}
            >
              Áp dụng
            </Button>
          </div>

          {preview === null ? (
            <p className="mt-4 text-sm text-content-subtle">
              Bấm “Xem trước” để đo chính xác số dòng sẽ ghi và số dữ liệu sẽ xoá trước khi áp
              dụng.
            </p>
          ) : (
            <>
              <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
                <DefinitionRow label="Ngày bắt đầu" value={preview.window.fromDay} />
                <DefinitionRow label="Ngày kết thúc" value={preview.window.toDay} />
                <DefinitionRow
                  label="Số dòng DailyStat sẽ ghi"
                  value={String(preview.rollup.rowsWouldWrite)}
                />
                <DefinitionRow
                  label="Số ngày sẽ xoá"
                  value={String(preview.retention.candidateDays.length)}
                />
                <DefinitionRow
                  label="Số ClickLog sẽ xoá"
                  value={String(preview.retention.candidateClicks)}
                />
                <DefinitionRow
                  label="Số ngày cũ hơn ngưỡng bị bỏ qua"
                  value={String(preview.retention.skippedOldDays.length)}
                />
              </dl>

              {preview.window.truncated ? (
                <div
                  role="alert"
                  className="mt-4 rounded-card border border-warn bg-warn-soft px-3 py-2 text-sm text-warn"
                >
                  Cửa sổ gộp đã bị giới hạn ở 400 ngày gần nhất: ClickLog cũ hơn mốc này chưa được
                  xử lý trong lần chạy hiện tại.
                </div>
              ) : null}

              {preview.retention.skippedOldDays.length > 0 ? (
                <div
                  role="alert"
                  className="mt-4 rounded-card border border-danger bg-danger-soft px-3 py-2 text-sm text-danger-onSoft"
                >
                  <p className="font-medium">
                    Cảnh báo: {preview.retention.skippedOldDays.length} ngày cũ hơn ngưỡng nhưng
                    chưa được gộp — dữ liệu của các ngày này sẽ không bao giờ được dọn:
                  </p>
                  <p className="mt-1 break-words">{preview.retention.skippedOldDays.join(", ")}</p>
                </div>
              ) : null}
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader>
          <h2 className="text-sm font-semibold text-content">Bộ nhớ đệm Redis</h2>
        </CardHeader>
        <CardBody>
          <p className="text-sm text-content-muted">
            Bộ đệm cấu hình có TTL 10 giây, nên thao tác này chỉ giúp thay đổi được áp dụng ngay
            thay vì chờ tối đa khoảng 10 giây. Đây là tiện ích “áp dụng ngay”, không phải công cụ
            sửa lỗi.
          </p>
          <div className="mt-4">
            <Button variant="primary" loading={syncing} onClick={handleSync}>
              Đồng bộ Cấu hình ngay
            </Button>
          </div>
        </CardBody>
      </Card>

      <Dialog
        open={confirmOpen}
        onClose={() => {
          if (!applying) setConfirmOpen(false);
        }}
        title="Xác nhận bảo trì Database"
        footer={
          <div className="flex justify-end gap-2">
            <Button
              variant="ghost"
              disabled={applying}
              onClick={() => setConfirmOpen(false)}
            >
              Huỷ
            </Button>
            <Button variant="danger" loading={applying} onClick={handleApply}>
              Áp dụng
            </Button>
          </div>
        }
      >
        {preview === null ? null : (
          <>
            <p className="text-content">Thao tác này không thể hoàn tác. Số liệu đo được:</p>
            <ul className="mt-3 list-disc space-y-1 pl-5 text-content">
              <li>
                Cửa sổ gộp: {preview.window.fromDay} → {preview.window.toDay}
              </li>
              <li>Số dòng DailyStat sẽ ghi: {preview.rollup.rowsWouldWrite}</li>
              <li>
                Số ngày sẽ xoá: {preview.retention.candidateDays.length}
                {preview.retention.candidateDays.length > 0
                  ? ` (${preview.retention.candidateDays.join(", ")})`
                  : ""}
              </li>
              <li>Số ClickLog sẽ xoá: {preview.retention.candidateClicks}</li>
              <li>Số khoá reject sẽ xoá: {preview.retention.candidateRejectKeys}</li>
            </ul>
            {preview.retention.skippedOldDays.length > 0 ? (
              <p className="mt-3 text-danger-onSurface">
                Còn {preview.retention.skippedOldDays.length} ngày cũ hơn ngưỡng nhưng chưa được
                gộp; chúng sẽ tiếp tục tồn tại sau thao tác này.
              </p>
            ) : null}
          </>
        )}
      </Dialog>
    </div>
  );
}
