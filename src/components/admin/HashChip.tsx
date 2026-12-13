"use client";

import { cn } from "@/lib/ui/cn";

export interface HashChipProps {
  readonly value: string;
  readonly className?: string;
}

/**
 * Renders value.slice(0, 8) in a monospace chip. Never render more than 8 characters:
 * only ipHash / userAgentHash / short ids reach here, and the full value is private.
 */
export function HashChip({ value, className }: HashChipProps) {
  return (
    <span
      title="Đã ẩn danh (HMAC)"
      className={cn(
        "inline-flex items-center rounded-card border border-border bg-surface-sunken px-2 py-0.5 font-mono text-xs text-content-muted",
        className,
      )}
    >
      {value.slice(0, 8)}
    </span>
  );
}
