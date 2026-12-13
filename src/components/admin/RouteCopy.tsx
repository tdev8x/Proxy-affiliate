"use client";

import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

export function RouteCopy({ slug }: { slug: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const path = "/r/" + slug;
  async function copy() {
    try {
      await navigator.clipboard.writeText(new URL(path, window.location.origin).href);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2200);
  }
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <code className="max-w-[15rem] select-all truncate text-xs text-content-muted" title={path}>{path}</code>
      <button type="button" className="icon-button !h-7 !w-7" onClick={copy} title="Sao chép URL chuyển hướng" aria-label={`Sao chép URL ${path}`}>
        <Icon name={state === "copied" ? "check" : "copy"} size={15} />
      </button>
      <span role="status" className="text-xs text-content-muted">{state === "copied" ? "Đã chép" : state === "failed" ? "Không thể chép" : ""}</span>
    </span>
  );
}
