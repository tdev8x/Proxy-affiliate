import { Icon, type IconName } from "./Icon";
import { Sparkline } from "@/components/charts/Sparkline";
import { cn } from "@/lib/ui/cn";

export interface StatCardProps {
  label: string;
  value: string;
  hint?: string;
  sparkline?: readonly number[];
  tone?: "default" | "warn";
  icon?: IconName;
  color?: "mint" | "blue" | "purple" | "amber";
}

const tints = {
  mint: "bg-accent-soft text-accent",
  blue: "bg-info-soft text-info-onSurface",
  purple: "bg-violet-400/10 text-violet-300",
  amber: "bg-warn-soft text-warn",
};

export function StatCard({ label, value, hint, icon, color = "mint", sparkline, tone = "default" }: StatCardProps) {
  return (
    <section className={cn("min-w-0 rounded-card border bg-surface p-4 xl:p-5", tone === "warn" ? "border-warn" : "border-border")}>
      <div className="flex items-center gap-2 text-[13px] font-medium text-content-muted sm:text-sm">
        {icon && <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-[10px]", tints[color])}><Icon name={icon} /></span>}
        {label}
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <p className={cn("break-all text-2xl font-semibold tracking-tight tabular-nums xl:text-[30px]", tone === "warn" && "text-warn")}>{value}</p>
        {sparkline && sparkline.length > 1 && sparkline.some(Boolean) && <span className="hidden sm:block"><Sparkline points={sparkline} width={78} height={26} /></span>}
      </div>
      {hint && <p className="mt-2 text-xs leading-5 text-content-subtle">{hint}</p>}
    </section>
  );
}
