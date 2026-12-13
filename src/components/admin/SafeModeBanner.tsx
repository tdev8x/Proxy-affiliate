import { Badge } from "@/components/ui/Badge";

export interface SafeModeBannerProps {
  enabled: boolean;
  untilEpochSeconds: number;
}

export function SafeModeBanner({ enabled, untilEpochSeconds }: SafeModeBannerProps) {
  if (!enabled) return null;

  const nowEpochSeconds = Math.floor(Date.now() / 1000);

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2 rounded-xl border border-warn/40 bg-warn-soft p-3">
      <Badge variant="warn">Chế độ an toàn</Badge>
      {untilEpochSeconds > 0 ? (
        <>
          <span className="text-sm text-content">An toàn cho đến: </span>
          <span className="text-sm font-semibold text-warn">
            {untilEpochSeconds <= nowEpochSeconds ? "hết hạn" : `${untilEpochSeconds - nowEpochSeconds} giây còn lại`}
          </span>
        </>
      ) : (
        <span className="text-sm text-content-muted">Đang tạm dừng chuyển hướng cho đến khi bạn tắt chế độ này.</span>
      )}
    </div>
  );
}
