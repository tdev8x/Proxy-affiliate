"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Textarea } from "@/components/ui/Textarea";
import { Toggle } from "@/components/ui/Toggle";
import { useToast } from "@/components/ui/Toast";
import {
  SETTING_FORM_KEY_ORDER,
  SETTING_FORM_META,
  SETTING_GROUPS,
} from "@/lib/settings/form-meta";
import type { SettingKey } from "@/lib/settings/keys";

import { settingUpdateAction } from "../_actions/settings";

// HTML keys (safe_mode_html, thankyou_html) are served verbatim by /r/[slug] and /api/claim
// with no CSP and no sanitizer. The trust boundary is a single trusted OWNER operator, so this
// form deliberately does not sanitize them — sanitizing would break the arbitrary-operator-HTML
// feature. If the role model ever widens beyond one trusted OWNER, A8 must add sanitization.

type Primitive = string | number | boolean;
type DraftValue = string | boolean;

export interface SettingsFormProps {
  readonly snapshot: Readonly<Record<SettingKey, Primitive>>;
}

const INVALID_VALUE = "Giá trị cài đặt không hợp lệ.";
const NO_PERMISSION = "Không có quyền thực hiện thao tác.";
const RAW_HTML_WARNING =
  "Nội dung này được phục vụ nguyên văn dưới dạng HTML thô cho khách truy cập. Chỉ dán HTML từ nguồn bạn tin tưởng hoàn toàn.";

function parseNumberDraft(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function toDraft(
  snapshot: Readonly<Record<SettingKey, Primitive>>,
): Record<SettingKey, DraftValue> {
  const draft = {} as Record<SettingKey, DraftValue>;
  for (const key of SETTING_FORM_KEY_ORDER) {
    const value = snapshot[key];
    draft[key] = SETTING_FORM_META[key].kind === "boolean" ? Boolean(value) : String(value);
  }
  return draft;
}

function isDirty(key: SettingKey, draftValue: DraftValue, baselineValue: Primitive): boolean {
  const kind = SETTING_FORM_META[key].kind;
  if (kind === "boolean") {
    return Boolean(draftValue) !== Boolean(baselineValue);
  }
  if (kind === "number") {
    const parsed = parseNumberDraft(String(draftValue));
    return parsed === null
      ? String(draftValue) !== String(baselineValue)
      : parsed !== Number(baselineValue);
  }
  return String(draftValue) !== String(baselineValue);
}

export function SettingsForm({ snapshot }: SettingsFormProps) {
  const router = useRouter();
  const { toast } = useToast();

  const [baseline, setBaseline] = useState<Record<SettingKey, Primitive>>(() => ({
    ...snapshot,
  }));
  const [draft, setDraft] = useState<Record<SettingKey, DraftValue>>(() => toDraft(snapshot));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [savingKey, setSavingKey] = useState<SettingKey | null>(null);

  function updateDraft(key: SettingKey, value: DraftValue): void {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }

  function fieldError(key: SettingKey): string | undefined {
    const serverError = errors[key];
    if (serverError !== undefined) return serverError;
    if (SETTING_FORM_META[key].kind === "number" && parseNumberDraft(String(draft[key])) === null) {
      return INVALID_VALUE;
    }
    return undefined;
  }

  const dirtyKeys = SETTING_FORM_KEY_ORDER.filter(
    (key) =>
      SETTING_FORM_META[key].handledBy !== "safe-mode-card" &&
      isDirty(key, draft[key], baseline[key]),
  );

  function resetDraft(): void {
    setDraft(toDraft(baseline));
    setErrors({});
  }

  async function save(): Promise<void> {
    if (dirtyKeys.length === 0 || saving) return;
    setSaving(true);
    setErrors({});
    let failed = false;

    // Sequential on purpose: a parallel burst would race cfgver:counter and scatter audit order.
    // A failed key does not stop the loop; its error is shown inline and the rest still save.
    for (const key of dirtyKeys) {
      const meta = SETTING_FORM_META[key];
      const draftValue = draft[key];
      let value: Primitive;

      if (meta.kind === "boolean") {
        value = Boolean(draftValue);
      } else if (meta.kind === "number") {
        const parsed = parseNumberDraft(String(draftValue));
        if (parsed === null) {
          setErrors((prev) => ({ ...prev, [key]: INVALID_VALUE }));
          failed = true;
          continue;
        }
        value = parsed;
      } else {
        value = String(draftValue);
      }

      setSavingKey(key);
      try {
        const result = await settingUpdateAction(key, value);
        if (result.ok) {
          setBaseline((prev) => ({ ...prev, [key]: value }));
          setErrors((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
          });
        } else {
          setErrors((prev) => ({ ...prev, [key]: result.error }));
          failed = true;
        }
      } catch {
        setErrors((prev) => ({ ...prev, [key]: NO_PERMISSION }));
        failed = true;
      }
    }

    setSavingKey(null);
    setSaving(false);

    if (failed) {
      toast({ kind: "error", message: "Một số cài đặt chưa lưu được." });
    } else {
      toast({ kind: "success", message: "Đã lưu cài đặt." });
      router.refresh();
    }
  }

  function renderField(key: SettingKey) {
    const meta = SETTING_FORM_META[key];
    const id = `setting-${key}`;
    const error = fieldError(key);
    const invalid = error !== undefined;
    const value = draft[key];
    const fieldSaving = savingKey === key;

    if (meta.kind === "boolean") {
      return (
        <Field key={key} label={meta.label} hint={meta.hint} error={error} htmlFor={id}>
          <Toggle
            id={id}
            checked={Boolean(value)}
            onChange={(checked) => updateDraft(key, checked)}
            label=""
            disabled={saving}
          />
        </Field>
      );
    }

    if (meta.kind === "number") {
      return (
        <Field key={key} label={meta.label} hint={meta.hint} error={error} htmlFor={id}>
          <Input
            id={id}
            type="number"
            min={meta.min}
            max={meta.max}
            step={1}
            value={String(value)}
            onChange={(event) => updateDraft(key, event.target.value)}
            invalid={invalid}
            disabled={saving}
            aria-busy={fieldSaving || undefined}
          />
        </Field>
      );
    }

    if (meta.kind === "select") {
      return (
        <Field key={key} label={meta.label} hint={meta.hint} error={error} htmlFor={id}>
          <Select
            id={id}
            value={String(value)}
            onChange={(event) => updateDraft(key, event.target.value)}
            invalid={invalid}
            disabled={saving}
            aria-busy={fieldSaving || undefined}
          >
            {(meta.options ?? []).map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
      );
    }

    if (meta.kind === "textarea") {
      return (
        <Field key={key} label={meta.label} hint={meta.hint} error={error} htmlFor={id}>
          <div className="flex flex-col gap-2">
            {meta.htmlVerbatim ? (
              <p className="rounded-card border border-warn bg-warn-soft px-3 py-2 text-xs text-warn">
                {RAW_HTML_WARNING}
              </p>
            ) : null}
            <Textarea
              id={id}
              rows={meta.rows}
              value={String(value)}
              onChange={(event) => updateDraft(key, event.target.value)}
              invalid={invalid}
              disabled={saving}
              aria-busy={fieldSaving || undefined}
            />
          </div>
        </Field>
      );
    }

    return (
      <Field key={key} label={meta.label} hint={meta.hint} error={error} htmlFor={id}>
        <Input
          id={id}
          type="text"
          value={String(value)}
          onChange={(event) => updateDraft(key, event.target.value)}
          invalid={invalid}
          disabled={saving}
          aria-busy={fieldSaving || undefined}
        />
      </Field>
    );
  }

  const sections = SETTING_GROUPS.map((group) => {
    const keys = SETTING_FORM_KEY_ORDER.filter(
      (key) =>
        SETTING_FORM_META[key].group === group.id &&
        SETTING_FORM_META[key].handledBy !== "safe-mode-card",
    );
    if (keys.length === 0) return null;
    return (
      <section id={group.id} key={group.id} className="rounded-card border border-border bg-surface">
        <div className="border-b border-border px-4 py-3">
          <h2 className="text-sm font-semibold text-content">{group.title}</h2>
          <p className="mt-1 text-xs text-content-muted">{group.description}</p>
        </div>
        <div className="grid gap-4 px-4 py-4 xl:grid-cols-2">{keys.map((key) => renderField(key))}</div>
      </section>
    );
  });

  return (
    <div className="space-y-4">
      {sections}
      <div className="sticky bottom-3 z-10 shadow-xl flex flex-wrap items-center justify-between gap-3 rounded-card border border-border bg-surface-raised px-4 py-3">
        <span className="text-sm text-content-muted">
          {saving && savingKey !== null
            ? `Đang lưu: ${SETTING_FORM_META[savingKey].label}…`
            : dirtyKeys.length > 0
              ? `${dirtyKeys.length} thay đổi chưa lưu`
              : "Không có thay đổi chưa lưu"}
        </span>
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            onClick={resetDraft}
            disabled={saving || dirtyKeys.length === 0}
          >
            Hoàn tác
          </Button>
          <Button
            variant="primary"
            loading={saving}
            disabled={saving || dirtyKeys.length === 0}
            onClick={() => void save()}
          >
            Lưu thay đổi
          </Button>
        </div>
      </div>
    </div>
  );
}
