import type { ReactNode } from "react";

import { cn } from "@/lib/ui/cn";

type BadgeVariant = "ok" | "warn" | "danger" | "info" | "neutral";

const variants: Record<BadgeVariant, string> = {
  ok: "bg-ok-soft text-ok",
  warn: "bg-warn-soft text-warn",
  danger: "bg-danger-soft text-danger-onSoft",
  info: "bg-info-soft text-info-onSoft",
  neutral: "bg-surface-raised text-content-muted",
};

export interface BadgeProps {
  variant?: BadgeVariant;
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
}

export function Badge({ variant = "neutral", icon, children, className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium",
        variants[variant],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}
