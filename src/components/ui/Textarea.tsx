import type { TextareaHTMLAttributes } from "react";

import { cn } from "@/lib/ui/cn";

export interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

export function Textarea({ invalid = false, className, ...rest }: TextareaProps) {
  return (
    <textarea
      aria-invalid={invalid || undefined}
      className={cn(
        "min-h-24 w-full rounded-lg border bg-surface-sunken px-3 py-2 text-sm text-content placeholder:text-content-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50",
        invalid ? "border-danger" : "border-border-strong",
        className,
      )}
      {...rest}
    />
  );
}
