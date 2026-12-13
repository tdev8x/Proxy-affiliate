"use client";

import { fromVietnamInput, vietnamDateTime } from "@/lib/report-time";

import { useCallback, useEffect, useState } from "react";
import type { ChangeEvent } from "react";
import { useToast } from "@/components/ui/Toast";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Toggle } from "@/components/ui/Toggle";

import { createCampaignAction, updateCampaignAction } from "../_actions/campaigns";
import type { CampaignRowView } from "./CampaignsPanel";

export interface CampaignFormProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly row: CampaignRowView | null;
  readonly onSave: () => void;
}

const DEFAULT_TIMEZONE = "Asia/Ho_Chi_Minh";
const SLUG_PATTERN = "[a-z0-9-]{1,64}";

type FormData = {
  slug: string;
  name: string;
  timezone: string;
  startAt: string;
  endAt: string;
  fallbackUrl: string;
  preferredTags: string;
  isActive: boolean;
};

export function CampaignForm({ open, onClose, row, onSave }: CampaignFormProps) {
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState<FormData>(() => initialForm(row));

  const isCreate = row === null;

  useEffect(() => {
    setForm(initialForm(row));
    setErrors({});
  }, [open, row]);

  function initialForm(r: CampaignRowView | null): FormData {
    const create = r === null;
    const toLocal = (value: Date | null): string => {
      if (value === null) return "";
      return vietnamDateTime(new Date(value));
    };
    return {
      slug: create ? "" : r.slug,
      name: create ? "" : r.name,
      timezone: create ? DEFAULT_TIMEZONE : r.timezone,
      startAt: create ? "" : toLocal(r.startAt),
      endAt: create ? "" : toLocal(r.endAt),
      fallbackUrl: create ? "" : (r.fallbackUrl ?? ""),
      preferredTags: create ? "" : r.preferredTags.join(", "),
      isActive: create ? true : r.isActive,
    };
  }

  const handleChange = useCallback(
    (key: keyof FormData) => (event: ChangeEvent<HTMLInputElement>) => {
      setForm((prev) => ({ ...prev, [key]: event.target.value }));
    },
    [],
  );

  async function submit(): Promise<void> {
    setSubmitting(true);
    setErrors({});
    try {
      const raw = {
        slug: form.slug,
        name: form.name,
        timezone: form.timezone,
        startAt: fromVietnamInput(form.startAt, row?.startAt),
        endAt: fromVietnamInput(form.endAt, row?.endAt),
        fallbackUrl: form.fallbackUrl === "" ? "" : form.fallbackUrl,
        preferredTags: form.preferredTags,
        isActive: form.isActive,
      };

      const result =
        row === null
          ? await createCampaignAction(raw)
          : await updateCampaignAction(row.id, raw);

      if (result.ok) {
        toast({
          kind: "success",
          message: isCreate ? `Đã tạo chiến dịch ${form.slug}.` : "Đã lưu thay đổi.",
        });
        onSave();
      } else if ("errors" in result && result.errors !== undefined) {
        setErrors({ ...result.errors });
      } else if ("error" in result) {
        toast({ kind: "error", message: result.error });
      }
    } catch {
      toast({ kind: "error", message: "Không có quyền thực hiện thao tác." });
    } finally {
      setSubmitting(false);
    }
  }

  const footer = (
    <div className="flex justify-end gap-2">
      <Button variant="ghost" disabled={submitting} onClick={onClose}>
        Hủy
      </Button>
      <Button variant="primary" loading={submitting} disabled={submitting} onClick={submit}>
        Lưu
      </Button>
    </div>
  );

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={isCreate ? "Tạo chiến dịch" : "Sửa chiến dịch"}
      footer={footer}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Slug" htmlFor="form-slug" required error={errors.slug}>
          <Input
            id="form-slug"
            value={form.slug}
            onChange={handleChange("slug")}
            disabled={!isCreate}
            pattern={SLUG_PATTERN}
            maxLength={64}
            placeholder="abc-def-ghi"
          />
        </Field>
        <Field label="Tên chiến dịch" htmlFor="form-name" required error={errors.name}>
          <Input id="form-name" value={form.name} onChange={handleChange("name")} maxLength={200} />
        </Field>
        <Field label="Múi giờ" htmlFor="form-timezone" required error={errors.timezone}>
          <Input id="form-timezone" value={form.timezone} onChange={handleChange("timezone")} />
        </Field>
        <Field label="Bắt đầu (giờ Việt Nam)" htmlFor="form-startat" error={errors.startAt}>
          <Input
            id="form-startat"
            type="datetime-local"
            value={form.startAt}
            onChange={handleChange("startAt")}
          />
        </Field>
        <Field label="Kết thúc (giờ Việt Nam)" htmlFor="form-endat" error={errors.endAt}>
          <Input
            id="form-endat"
            type="datetime-local"
            value={form.endAt}
            onChange={handleChange("endAt")}
          />
        </Field>
        {errors.window ? (
          <p id="form-window-error" role="alert" className="mt-1 text-xs text-danger-onSurface">
            {errors.window}
          </p>
        ) : null}
        <Field label="URL fallback" htmlFor="form-fallbackurl" error={errors.fallbackUrl}>
          <Input
            id="form-fallbackurl"
            value={form.fallbackUrl}
            onChange={handleChange("fallbackUrl")}
            placeholder="https://example.com/"
          />
        </Field>
        <Field label="Thẻ ưa thích" htmlFor="form-preferredtags" error={errors.preferredTags}>
          <Input
            id="form-preferredtags"
            value={form.preferredTags}
            onChange={handleChange("preferredTags")}
            placeholder="Cách nhau bằng dấu phẩy, tối đa 32 thẻ."
          />
        </Field>
        <Field label="Hoạt động" htmlFor="form-active" error={errors.isActive}>
          <Toggle
            id="form-active"
            checked={form.isActive}
            onChange={(checked) => setForm((prev) => ({ ...prev, isActive: checked }))}
            label=""
          />
        </Field>
      </form>
    </Dialog>
  );
}
