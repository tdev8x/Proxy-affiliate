"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { Icon } from "./Icon";

export const PublicOrigin = createContext("");

async function copyUrl(url: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(url);
  const field = document.createElement("textarea");
  const previous = document.activeElement;
  field.value = url;
  field.readOnly = true;
  field.style.cssText = "position:fixed;top:0;left:-9999px";
  document.body.append(field);
  try {
    field.select();
    if (!document.execCommand("copy")) throw new Error("Copy unavailable");
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
  }
}

export function RouteCopy({ slug }: { slug: string }) {
  const publicOrigin = useContext(PublicOrigin);
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const path = "/r/" + slug;
  async function copy() {
    try {
      await copyUrl(new URL(path, publicOrigin || window.location.origin).href);
      setState("copied");
    } catch {
      setState("failed");
    }
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2200);
  }
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <code className="max-w-[15rem] select-all truncate text-xs text-content-muted" title={publicOrigin + path}>{state === "failed" ? publicOrigin + path : path}</code>
      <button type="button" className="icon-button !h-7 !w-7" onClick={copy} title="Sao chép URL chuyển hướng" aria-label={`Sao chép URL ${path}`}>
        <Icon name={state === "copied" ? "check" : "copy"} size={15} />
      </button>
      <span role="status" className="text-xs text-content-muted">{state === "copied" ? "Đã chép" : state === "failed" ? "Không thể chép" : ""}</span>
    </span>
  );
}
