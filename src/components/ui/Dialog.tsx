"use client";

import { useEffect, useRef } from "react";
import type { ReactNode } from "react";

export interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
}

export function Dialog({ open, onClose, title, children, footer }: DialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      triggerRef.current = document.activeElement as HTMLElement | null;
      if (!el.open) el.showModal();
      document.body.style.overflow = "hidden";
    } else if (el.open) {
      el.close();
    }
    return () => {
      document.body.style.overflow = "";
    };
  }, [open]);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    const handleClose = () => {
      document.body.style.overflow = "";
      triggerRef.current?.focus();
    };
    el.addEventListener("close", handleClose);
    return () => el.removeEventListener("close", handleClose);
  }, []);

  return (
    <dialog
      ref={dialogRef}
      aria-label={title}
      onCancel={(event) => {
        // Esc triggers the native `cancel` event; keep React state in sync.
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        // Native <dialog> reports a backdrop click with the dialog itself as target.
        if (event.target === dialogRef.current) onClose();
      }}
      className="w-full max-w-lg rounded-card border border-border bg-surface p-0 text-content backdrop:bg-black/60"
    >
      <div className="sticky top-0 z-10 flex items-center justify-between border-b border-border bg-surface px-5 py-4">
        <h2 className="text-sm font-semibold text-content">{title}</h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Đóng"
          className="rounded-card p-1 text-content-muted transition-colors hover:bg-surface hover:text-content focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
        >
          <svg
            className="h-4 w-4"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M6 6l12 12M18 6L6 18" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </div>
      <div className="p-5 text-sm text-content">{children}</div>
      {footer ? <div className="sticky bottom-0 border-t border-border bg-surface px-5 py-4">{footer}</div> : null}
    </dialog>
  );
}
