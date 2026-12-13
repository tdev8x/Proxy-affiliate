"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Card, CardBody, CardHeader } from "@/components/ui/Card";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/components/ui/Toast";

import { safeModeToggleAction } from "../_actions/settings";

export interface SafeModeCardProps {
  readonly enabled: boolean;
  readonly untilEpochSeconds: number;
}

const INVALID_VALUE = "Giá trị cài đặt không hợp lệ.";
const NO_PERMISSION = "Không có quyền thực hiện thao tác.";

function parseUntil(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return 0;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function formatRemaining(seconds: number): string {
  if (seconds <= 0) return "Đã hết hạn (sẽ tự tắt ở lần đọc tiếp theo)";
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const secs = seconds % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days} ngày`);
  if (hours > 0) parts.push(`${hours} giờ`);
  if (minutes > 0) parts.push(`${minutes} phút`);
  if (days === 0 && hours === 0) parts.push(`${secs} giây`);
  return parts.join(" ");
}

export function SafeModeCard({ enabled, untilEpochSeconds }: SafeModeCardProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [enabledDraft, setEnabledDraft] = useState(enabled);
  const [untilDraft, setUntilDraft] = useState(String(untilEpochSeconds));
  const [saving, setSaving] = useState(false);
  const [nowSeconds, setNowSeconds] = useState<number | null>(null);

  useEffect(() => {
    setEnabledDraft(enabled);
    setUntilDraft(String(untilEpochSeconds));
  }, [enabled, untilEpochSeconds]);

  useEffect(() => {
    setNowSeconds(Math.floor(Date.now() / 1000));
  }, []);

  async function persist(nextEnabled: boolean, nextUntil: number): Promise<boolean> {
    setSaving(true);
    try {
      const result = await safeModeToggleAction(nextEnabled, nextUntil);
      if (result.ok) {
        toast({
          kind: "success",
          message: nextEnabled ? "Đã bật chế độ an toàn." : "Đã tắt chế độ an toàn.",
        });
        router.refresh();
        return true;
      }
      toast({ kind: "error", message: result.error });
      return false;
    } catch {
      toast({ kind: "error", message: NO_PERMISSION });
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(next: boolean): Promise<void> {
    const previous = enabledDraft;
    setEnabledDraft(next);
    const until = next ? parseUntil(untilDraft) : 0;
    if (until === null) {
      toast({ kind: "error", message: INVALID_VALUE });
      setEnabledDraft(previous);
      return;
    }
    const ok = await persist(next, until);
    if (!ok) setEnabledDraft(previous);
  }

  async function handleSaveDeadline(): Promise<void> {
    const until = parseUntil(untilDraft);
    if (until === null) {
      toast({ kind: "error", message: INVALID_VALUE });
      return;
    }
    await persist(enabledDraft, until);
  }

  const hasDeadline = untilEpochSeconds > 0;
  const deadlineText = hasDeadline
    ? `${new Date(untilEpochSeconds * 1000).toLocaleString("vi-VN", { timeZone: "Asia/Ho_Chi_Minh" })} (VN)`
    : "0 — chỉ bật/tắt thủ công";
  const remainingText =
    hasDeadline && nowSeconds !== null ? formatRemaining(untilEpochSeconds - nowSeconds) : "—";

  return (
    <Card>
      <CardHeader>
        <h2 className="text-sm font-semibold text-content">Chế độ an toàn</h2>
      </CardHeader>
      <CardBody className="space-y-4">
        <p
          role="alert"
          className="rounded-card border border-danger bg-danger-soft px-3 py-2 text-sm text-danger-onSoft"
        >
          Bật Chế độ an toàn sẽ dừng TOÀN BỘ lưu lượng công khai và phục vụ nội dung{" "}
          <code>safe_mode_html</code> cho mọi khách truy cập.
        </p>

        <Toggle
          id="safe-mode-enabled"
          checked={enabledDraft}
          onChange={(checked) => void handleToggle(checked)}
          label="Bật chế độ an toàn"
          disabled={saving}
        />

        {enabledDraft ? (
          <div className="space-y-3">
            <Field
              label="Thời điểm hết hạn (Unix epoch giây)"
              htmlFor="safe-mode-until"
              hint="0 = chỉ bật/tắt thủ công. Giá trị là mốc thời gian tuyệt đối tính bằng giây kể từ 1970-01-01 UTC, không phải khoảng thời gian."
            >
              <Input
                id="safe-mode-until"
                type="number"
                min={0}
                max={2_000_000_000}
                step={1}
                value={untilDraft}
                onChange={(event) => setUntilDraft(event.target.value)}
                disabled={saving}
              />
            </Field>
            <Button
              variant="ghost"
              onClick={() => void handleSaveDeadline()}
              disabled={saving}
              loading={saving}
            >
              Lưu thời hạn
            </Button>
          </div>
        ) : null}

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-content-muted">Hạn hiện tại</dt>
          <dd className="tabular-nums text-content">{deadlineText}</dd>
          <dt className="text-content-muted">Còn lại</dt>
          <dd className="text-content">{remainingText}</dd>
        </dl>
      </CardBody>
    </Card>
  );
}
