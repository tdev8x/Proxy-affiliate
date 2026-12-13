import type { ReactNode } from "react";

import { cn } from "@/lib/ui/cn";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}

export function EmptyState({ icon, title, description, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center gap-3 rounded-card border border-border bg-surface px-6 py-14 text-center",
        className,
      )}
    >
      <div className="mb-1 rounded-2xl bg-accent-soft p-3 text-accent">
        {icon ?? (
          <svg
            className="h-7 w-7"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.5"
            aria-hidden="true"
          >
            <path
              d="M3 7v10a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-6l-2-2H5a2 2 0 0 0-2 2Z"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        )}
      </div>
      <p className="text-sm font-medium text-content">{title}</p>
      {description ? <p className="max-w-sm text-sm text-content-muted">{description}</p> : null}
      {action ? <div>{action}</div> : null}
    </div>
  );
}
