"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { useToast } from "@/components/ui/Toast";

import { securityFlushAction } from "../_actions/security";

interface FlushButtonProps {
  readonly disabled: boolean;
}

export function FlushButton({ disabled }: FlushButtonProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  async function confirmFlush(): Promise<void> {
    setBusy(true);
    try {
      const result = await securityFlushAction();
      if (result.ok) {
        const suffix = result.truncated ? " Vẫn còn — bấm lại để xóa tiếp." : "";
        toast({ kind: "success", message: `Đã xóa ${result.deleted} bộ đếm.${suffix}` });
        setOpen(false);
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

  return (
    <>
      <Button variant="danger" disabled={disabled} onClick={() => setOpen(true)}>
        Xóa bộ đếm IP
      </Button>

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Xóa bộ đếm IP"
        footer={
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setOpen(false)} disabled={busy}>
              Hủy
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void confirmFlush()}>
              Xóa
            </Button>
          </div>
        }
      >
        <div className="space-y-2">
          <p>
            Chỉ xóa bộ đếm giới hạn theo IP — <span className="font-mono text-xs">rl:ip:min:*</span> và{" "}
            <span className="font-mono text-xs">rl:ip:day:*</span> — tối đa 200 key mỗi lần bấm.
          </p>
          <p className="text-xs text-content-muted">
            Không đụng bộ đếm reject (rl:rej:*), đăng nhập (rl:login:*) hay claim
            (rl:claim:reject:*). Nếu còn key, bấm lại để xóa tiếp.
          </p>
        </div>
      </Dialog>
    </>
  );
}
