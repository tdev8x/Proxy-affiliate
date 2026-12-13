import type { ReactNode } from "react";

import { cn } from "@/lib/ui/cn";

export interface FieldProps {
  label: string;
  hint?: string;
  error?: string;
  htmlFor: string;
  required?: boolean;
  children: ReactNode;
  className?: string;
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  required = false,
  children,
  className,
}: FieldProps) {
  // Hint and error occupy the same slot so switching between them causes no layout shift.
  const hasMessage = Boolean(error || hint);
  return (
    <div className={cn("flex min-w-0 flex-col gap-1.5", className)}>
      <label htmlFor={htmlFor} className="text-sm font-medium text-content">
        {label}
        {required ? (
          <span className="text-danger-onSurface" aria-hidden="true">
            {" "}
            *
          </span>
        ) : null}
      </label>
      {children}
      {hasMessage ? (
        <p
          id={error ? `${htmlFor}-error` : `${htmlFor}-hint`}
          role={error ? "alert" : undefined}
          className={cn("text-xs leading-5", error ? "text-danger-onSurface" : "text-content-muted")}
        >
          {error ?? hint}
        </p>
      ) : null}
    </div>
  );
}
