"use client";

import { useRouter } from "next/navigation";

import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";

import type { AuditQuery, AuditAction, AuditEntityType } from "@/lib/admin/audit-query";

export interface AuditFilterBarProps {
  readonly current: AuditQuery;
}

const RANGE_OPTIONS: readonly { readonly value: "1" | "7" | "30"; readonly label: string }[] = [
  { value: "1", label: "1 ngày" },
  { value: "7", label: "7 ngày" },
  { value: "30", label: "30 ngày" },
];

const ACTION_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["campaign.create", "Tạo chiến dịch"],
  ["campaign.update", "Cập nhật chiến dịch"],
  ["campaign.activate", "Kích hoạt chiến dịch"],
  ["campaign.archive", "Lưu trữ chiến dịch"],
  ["link.create", "Tạo liên kết"],
  ["link.update", "Cập nhật liên kết"],
  ["link.activate", "Kích hoạt liên kết"],
  ["link.deactivate", "Vô hiệu hóa liên kết"],
  ["link.archive", "Lưu trữ liên kết"],
  ["link.restore", "Phục hồi liên kết"],
  ["platform.enable", "Bật nền tảng"],
  ["platform.disable", "Tắt nền tảng"],
  ["platform.weight.update", "Cập nhật trọng số nền tảng"],
];

const ENTITY_TYPE_LABELS: ReadonlyArray<readonly [string, string]> = [
  ["Campaign", "Chiến dịch"],
  ["AffiliateLink", "Liên kết"],
  ["PlatformProfile", "Nền tảng"],
];

export function AuditFilterBar({ current }: AuditFilterBarProps) {
  const router = useRouter();

  function apply(next: AuditQuery): void {
    const params = new URLSearchParams();
    params.set("days", String(next.days));
    if (next.entityType !== null) params.set("entityType", next.entityType);
    if (next.action !== null) params.set("action", next.action);
    if (next.entityId !== null) params.set("entityId", next.entityId);
    if (next.actor !== null) params.set("actor", next.actor);
    params.set("limit", String(next.limit));

    // INVARIANT: the cursor is deliberately NEVER copied into the new URL. A cursor is a
    // (createdAt, id) anchor computed under filter A; replaying it under filter B seeks
    // into a different result set and would skip or duplicate rows. Every filter change
    // therefore restarts from the first page.
    router.push(`/admin/audit?${params.toString()}`);
  }

  function changeDays(value: string): void {
    const days = value === "1" || value === "7" || value === "30" ? (Number(value) as 1 | 7 | 30) : current.days;
    apply({ ...current, days });
  }

  function changeEntityType(value: string): void {
    apply({ ...current, entityType: value === "" ? null : (value as AuditEntityType) });
  }

  function changeAction(value: string): void {
    apply({ ...current, action: value === "" ? null : (value as AuditAction) });
  }

  function changeEntityId(value: string): void {
    const trimmed = value.trim();
    apply({ ...current, entityId: trimmed === "" ? null : trimmed });
  }

  function changeActor(value: string): void {
    const trimmed = value.trim();
    apply({ ...current, actor: trimmed === "" ? null : trimmed });
  }

  return (
    <div className="filter-panel mb-5 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
      <Field label="Khoảng thời gian" htmlFor="filter-audit-days">
        <Select
          id="filter-audit-days"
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

      <Field label="Loại đối tượng" htmlFor="filter-audit-entity-type">
        <Select
          id="filter-audit-entity-type"
          value={current.entityType ?? ""}
          onChange={(event) => changeEntityType(event.target.value)}
        >
          <option value="">Tất cả</option>
          {ENTITY_TYPE_LABELS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="Hành động" htmlFor="filter-audit-action">
        <Select
          id="filter-audit-action"
          value={current.action ?? ""}
          onChange={(event) => changeAction(event.target.value)}
        >
          <option value="">Tất cả</option>
          {ACTION_LABELS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>

      <Field label="ID đối tượng" htmlFor="filter-audit-entity-id">
        <Input
          id="filter-audit-entity-id"
          defaultValue={current.entityId ?? ""}
          maxLength={32}
          placeholder="ID đối tượng (cuid)"
          onChange={(event) => changeEntityId(event.target.value)}
        />
      </Field>

      <Field label="Người thực hiện" htmlFor="filter-audit-actor">
        <Input
          id="filter-audit-actor"
          defaultValue={current.actor ?? ""}
          maxLength={254}
          placeholder="Email người thực hiện"
          onChange={(event) => changeActor(event.target.value)}
        />
      </Field>
    </div>
  );
}
