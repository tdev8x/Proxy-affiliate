import type { InputHTMLAttributes } from "react";

import { cn } from "@/lib/ui/cn";

export interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  invalid?: boolean;
}

export function Input({ invalid = false, className, ...rest }: InputProps) {
  return (
    <input
      aria-invalid={invalid || undefined}
      className={cn(
        "h-10 w-full rounded-lg border bg-surface-sunken px-3 text-sm text-content placeholder:text-content-subtle transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:cursor-not-allowed disabled:opacity-50",
        invalid ? "border-danger" : "border-border-strong",
        className,
      )}
      {...rest}
    />
  );
}
