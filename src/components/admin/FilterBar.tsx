"use client";

import { useRouter } from "next/navigation";

import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";

import type { LogsQuery } from "@/lib/admin/query-schema";
import { REJECT_REASON_LABELS, type RejectReason } from "@/components/admin/StatusBadge";

export interface FilterBarProps {
  readonly campaigns: readonly { readonly id: string; readonly slug: string }[];
  readonly current: LogsQuery;
}

const RANGE_OPTIONS: readonly { readonly value: "1" | "7" | "30"; readonly label: string }[] = [
  { value: "1", label: "1 ngày" },
  { value: "7", label: "7 ngày" },
  { value: "30", label: "30 ngày" },
];

const REASON_OPTIONS = Object.entries(REJECT_REASON_LABELS) as ReadonlyArray<
  readonly [RejectReason, string]
>;

export function FilterBar({ campaigns, current }: FilterBarProps) {
  const router = useRouter();

  function apply(next: LogsQuery): void {
    const params = new URLSearchParams();
    params.set("days", String(next.days));
    if (next.isValid !== null) params.set("isValid", String(next.isValid));
    if (next.campaignId !== null) params.set("campaignId", next.campaignId);
    if (next.stage !== null) params.set("stage", next.stage);
    if (next.country !== null) params.set("country", next.country);
    if (next.reason !== null) params.set("reason", next.reason);
    if (next.q !== null) params.set("q", next.q);
    params.set("limit", String(next.limit));

    // INVARIANT: the cursor is deliberately NEVER copied into the new URL. A cursor is a
    // (createdAt, id) anchor computed under filter A; replaying it under filter B seeks
    // into a different result set and would skip or duplicate rows. Every filter change
    // therefore restarts from the first page.
    router.push(`/admin/logs?${params.toString()}`);
  }

  function changeDays(value: string): void {
    const days =
      value === "1" || value === "7" || value === "30"
        ? (Number(value) as 1 | 7 | 30)
        : current.days;
    apply({ ...current, days });
  }

  function changeValid(value: string): void {
    const isValid = value === "true" ? true : value === "false" ? false : null;
    apply({ ...current, isValid });
  }

  function changeCampaign(value: string): void {
    apply({ ...current, campaignId: value === "" ? null : value });
  }

  function changeCountry(value: string): void {
    const trimmed = value.trim();
    apply({ ...current, country: trimmed === "" ? null : trimmed });
  }

  function changeReason(value: string): void {
    apply({ ...current, reason: value === "" ? null : (value as RejectReason) });
  }

  function changeQ(value: string): void {
    const trimmed = value.trim();
    apply({ ...current, q: trimmed === "" ? null : trimmed });
  }

  return (
    <div className="filter-panel mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <Field label="Khoảng thời gian" htmlFor="filter-days">
        <Select
          id="filter-days"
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

      <Field label="Trạng thái hợp lệ" htmlFor="filter-valid">
        <Select
          id="filter-valid"
          value={current.isValid === null ? "" : String(current.isValid)}
          onChange={(event) => changeValid(event.target.value)}
        >
          <option value="">Tất cả</option>
          <option value="true">Hợp lệ</option>
          <option value="false">Bị từ chối</option>
        </Select>
      </Field>

      <Field label="Chiến dịch" htmlFor="filter-campaign">
        <Select
          id="filter-campaign"
          value={current.campaignId ?? ""}
          onChange={(event) => changeCampaign(event.target.value)}
        >
          <option value="">Tất cả</option>
          {campaigns.map((campaign) => (
            <option key={campaign.id} value={campaign.id}>
              {campaign.slug}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Quốc gia" htmlFor="filter-country">
        <Input
          id="filter-country"
          defaultValue={current.country ?? ""}
          maxLength={10}
          placeholder="Mã 2 chữ cái"
          onChange={(event) => changeCountry(event.target.value)}
        />
      </Field>

      <Field label="Lý do từ chối" htmlFor="filter-reason">
        <Select
          id="filter-reason"
          value={current.reason ?? ""}
          onChange={(event) => changeReason(event.target.value)}
        >
          <option value="">Tất cả</option>
          {REASON_OPTIONS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Tiền tố ID" htmlFor="filter-q">
        <Input
          id="filter-q"
          defaultValue={current.q ?? ""}
          maxLength={24}
          placeholder="Tiền tố ID"
          onChange={(event) => changeQ(event.target.value)}
        />
      </Field>
    </div>
  );
}
