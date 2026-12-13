"use client";

import { ReactNode, useMemo } from "react";

interface JsonDiffProps {
  readonly before: unknown;
  readonly after: unknown;
}

const TRUNCATE = 160;

function isObject(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Best-effort stringify: audit JSON is operator-supplied but still well-formed JSON, so this
 *  never throws in practice; the catch keeps the component total for any shape anyway. */
function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}

function truncate(value: string): string {
  if (value.length <= TRUNCATE) return value;
  return value.slice(0, TRUNCATE) + "…";
}

type Display = { readonly shown: string; readonly full: string };

function valueDisplay(value: unknown): Display {
  const full = safeStringify(value);
  return { shown: truncate(full), full };
}

/**
 * Renders a before/after diff as plain text nodes only. `dangerouslySetInnerHTML` is
 * forbidden: audit JSON is operator-supplied content and must never become markup.
 */
function renderDiff(before: unknown, after: unknown): ReactNode {
  if (before === null && after === null) {
    return "—";
  }

  if (before === null && after !== null) {
    const { shown, full } = valueDisplay(after);
    return (
      <>
        Tạo mới: <span title={full}>{shown}</span>
      </>
    );
  }

  if (isObject(before) && isObject(after)) {
    const b = before as Record<string, unknown>;
    const a = after as Record<string, unknown>;
    const keys = new Set([...Object.keys(b), ...Object.keys(a)]);
    const changed = Array.from(keys).filter(
      (key) => safeStringify(b[key]) !== safeStringify(a[key]),
    );
    if (changed.length === 0) {
      return "Không đổi";
    }
    const entries = changed.map((key) => {
      const oldV = b[key];
      const newV = a[key];
      return (
        <span key={key} className="inline-block">
          {key}:{" "}
          {oldV === undefined ? (
            "—"
          ) : (
            <span title={valueDisplay(oldV).full}>{valueDisplay(oldV).shown}</span>
          )}
          {" → "}
          {newV === undefined ? (
            "—"
          ) : (
            <span title={valueDisplay(newV).full}>{valueDisplay(newV).shown}</span>
          )}
        </span>
      );
    });
    return entries.flatMap((entry, index) =>
      index > 0 ? [" ; ", entry] : [entry],
    );
  }

  // Any non-object value -> its JSON.stringify text.
  const { shown, full } = valueDisplay(after);
  return <span title={full}>{shown}</span>;
}

export function JsonDiff({ before, after }: JsonDiffProps) {
  const content = useMemo(() => renderDiff(before, after), [before, after]);
  return <span className="text-xs text-content-muted">{content}</span>;
}
