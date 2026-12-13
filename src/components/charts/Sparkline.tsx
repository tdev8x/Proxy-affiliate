import { cn } from "@/lib/ui/cn";

export interface SparklineProps {
  points: readonly number[];
  width?: number;
  height?: number;
  className?: string;
}

export function Sparkline({ points, width = 160, height = 40, className }: SparklineProps) {
  const safePoints = points.length === 0 ? [0] : points;
  const max = Math.max(...safePoints, 0);
  const min = Math.min(...safePoints, 0);
  const range = max - min;
  const denominator = Math.max(safePoints.length - 1, 1);
  const padding = 2;
  const usableWidth = Math.max(width - padding * 2, 1);
  const usableHeight = Math.max(height - padding * 2, 1);
  const coords = safePoints.map((point, index) => {
    const x = padding + (index / denominator) * usableWidth;
    const y = range === 0 ? height - padding : padding + (1 - (point - min) / range) * usableHeight;
    return `${x},${y}`;
  });

  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} className={cn("text-accent", className)} aria-hidden="true">
      <polyline points={coords.join(" ")} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
