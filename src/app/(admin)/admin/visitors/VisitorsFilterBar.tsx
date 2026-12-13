"use client";

import { useRouter } from "next/navigation";

import { Field } from "@/components/ui/Field";
import { Select } from "@/components/ui/Select";

import type { VisitorsQuery } from "@/lib/admin/visitors-query";

export interface VisitorsFilterBarProps {
  readonly current: VisitorsQuery;
}

const RANGE_OPTIONS: readonly { readonly value: "1" | "7" | "30"; readonly label: string }[] = [
  { value: "1", label: "1 ngày" },
  { value: "7", label: "7 ngày" },
  { value: "30", label: "30 ngày" },
];

export function VisitorsFilterBar({ current }: VisitorsFilterBarProps) {
  const router = useRouter();

  function apply(next: VisitorsQuery): void {
    const params = new URLSearchParams();
    params.set("days", String(next.days));
    params.set("limit", String(next.limit));

    // INVARIANT: the cursor is deliberately NEVER copied into the new URL. A cursor is a
    // (lastSeenAt, id) anchor computed under filter A; replaying it under filter B seeks
    // into a different result set and would skip or duplicate rows. Every filter change
    // therefore restarts from the first page.
    router.push(`/admin/visitors?${params.toString()}`);
  }

  function changeDays(value: string): void {
    const days =
      value === "1" || value === "7" || value === "30" ? (Number(value) as 1 | 7 | 30) : current.days;
    apply({ ...current, days });
  }

  return (
    <div className="filter-panel mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <Field label="Khoảng thời gian" htmlFor="filter-visitors-days">
        <Select
          id="filter-visitors-days"
          value={String(current.days)}
          onChange={(event) => changeDays(event.target.value)}
        >
          {RANGE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>
    </div>
  );
}
