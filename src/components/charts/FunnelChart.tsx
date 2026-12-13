import type { FunnelStageRow } from "@/lib/admin/chart-metrics";

const display = {
  REQUEST: { label: "Click hợp lệ", color: "bg-accent" },
  LANDING_VIEW: { label: "Nhận liên kết", color: "bg-info-onSurface" },
  REDIRECT: { label: "Chuyển hướng", color: "bg-violet-400" },
};

export function FunnelChart({ stages }: { stages: readonly FunnelStageRow[] }) {
  const noClaim = stages.every(stage => stage.key === "REQUEST" || stage.value === 0);
  return (
    <ol className="space-y-6">
      {stages.map(({ key, value, ratio, overRequest }) => (
        <li key={key}>
          <div className="mb-2.5 flex items-center gap-2 text-sm tabular-nums">
            <span className={`h-2 w-2 rounded-full ${display[key].color}`} />
            <span title={key} className="flex-1 text-content-muted">{display[key].label}</span>
            <span className="font-semibold">{value.toLocaleString("vi-VN")}</span>
            <span className={`min-w-12 text-right text-xs ${overRequest ? "text-warn" : "text-content-subtle"}`}>
              {ratio === null || (noClaim && key !== "REQUEST") ? "—" : ratio.toLocaleString("vi-VN", { style: "percent", maximumFractionDigits: 1 })}
            </span>
          </div>
          <div className="h-2 overflow-hidden rounded-full bg-surface-raised">
            <div className={`traffic-progress h-full rounded-full ${overRequest ? "bg-warn" : display[key].color}`}
              style={{ width: `${Math.min(1, ratio ?? 0) * 100}%` }} />
          </div>
        </li>
      ))}
    </ol>
  );
}
