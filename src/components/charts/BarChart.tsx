import { Icon } from "@/components/admin/Icon";
import { computeBarScale } from "@/lib/admin/chart-metrics";

export interface BarChartProps {
  readonly points: readonly number[];
  readonly labels: readonly string[];
  readonly timezoneLabel: string;
}

export function BarChart({ points, labels, timezoneLabel }: BarChartProps) {
  const scale = computeBarScale(points);
  const steps = scale.ceiling < 4 ? scale.ceiling : 4;
  const ticks = Array.from({ length: steps + 1 }, (_, i) => steps ? Math.round(i * scale.ceiling / steps) : 0);
  const clamped = new Set(scale.clampIndices);
  const skip = Math.ceil(points.length / 7);

  return (
    <div className={points.length > 7 ? "traffic-chart dense-days" : "traffic-chart"}>
      <div className="relative h-[194px]">
        {!scale.allZero && ticks.map((tick) => (
          <div key={tick} className="absolute inset-x-0 flex items-center gap-3 text-[11px] text-content-subtle"
            style={{ bottom: `${100 * tick / scale.ceiling}%`, transform: "translateY(50%)" }}>
            <span className="w-10 shrink-0 truncate text-right" title={String(tick)}>{tick.toLocaleString("vi-VN", { notation: tick > 99999 ? "compact" : "standard" })}</span>
            <div className="flex-1 border-t border-dashed border-border" />
          </div>
        ))}
        {scale.allZero && (
          <div className="chart-empty absolute inset-0 flex flex-col items-center justify-center gap-2 rounded-lg text-center">
            <span className="mb-1 grid h-11 w-11 place-items-center rounded-xl border border-border bg-surface-raised text-accent"><Icon name="chart" size={23} /></span>
            <p className="text-sm font-medium">Chưa có lượt click hợp lệ</p>
            <p className="px-3 text-xs text-content-muted">Biểu đồ sẽ cập nhật khi có lượt truy cập đầu tiên trong kỳ.</p>
          </div>
        )}
        <ol className={`absolute inset-y-0 right-0 flex ${scale.allZero ? "left-0" : "left-[52px]"}`}
          aria-label={`Lượt click theo ngày, múi giờ ${timezoneLabel}`}>
          {points.map((point, index) => {
            const label = labels[index];
            const high = clamped.has(index);
            const ratio = scale.ceiling ? (high ? 1 : point / scale.ceiling) : 0;
            return (
              <li key={index} className={`group relative flex min-w-0 flex-1 items-end justify-center rounded-md ${scale.allZero ? "" : "hover:bg-white/5 focus-visible:bg-white/5"}`}
                tabIndex={scale.allZero ? undefined : 0} aria-label={`${label}, ${point} lượt click`}>
                {ratio > 0 && <span className={`traffic-bar ${high ? "bg-warn" : "bg-accent"}`}
                  style={{ height: `${ratio * 100}%` }} />}
                {!scale.allZero && <span role="tooltip" className={`chart-tip ${index < points.length / 4 ? "left-0" : index >= points.length * .75 ? "right-0" : ""}`}>
                  {label} · {point.toLocaleString("vi-VN")} click
                </span>}
                {(index % skip === 0 && index <= points.length - 1 - skip || index === points.length - 1) &&
                  <span className={`chart-day ${index === 0 ? "first-day" : index === points.length - 1 ? "last-day" : ""}`}>{label}</span>}
              </li>
            );
          })}
        </ol>
      </div>
      <div className="mt-10 flex flex-wrap items-center justify-between gap-2 text-xs text-content-subtle">
        <span className="inline-flex items-center gap-2"><span className="h-2 w-2 rounded-sm bg-accent" />Lượt click hợp lệ</span>
        <span title={scale.insufficientData ? "chưa đủ dữ liệu cho P99" : "Cột vượt P99 được đánh dấu"}>Múi giờ {timezoneLabel}</span>
      </div>
      {scale.clampIndices.map((i) => <p key={i} className="mt-2 text-xs text-warn">{`▲ vượt ngưỡng: ${points[i]} (${labels[i]})`}</p>)}
    </div>
  );
}
