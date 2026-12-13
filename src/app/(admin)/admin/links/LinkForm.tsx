"use client";

import { useCallback, useEffect, useState } from "react";
import type { ChangeEvent } from "react";
import { useToast } from "@/components/ui/Toast";
import type { LinkRole, ProviderType } from "@prisma/client";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Select } from "@/components/ui/Select";
import { Toggle } from "@/components/ui/Toggle";

import { linkCreateAction, linkUpdateAction } from "../_actions/links";
import type { CampaignOption, LinkRowView } from "./LinksPanel";

export interface LinkFormProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly row: LinkRowView | null;
  readonly campaigns: readonly CampaignOption[];
  readonly defaultCampaignId: string;
  readonly onSave: () => void;
}

const PROVIDER_LABELS: Record<ProviderType, string> = {
  SHOPEE: "Shopee",
  LAZADA: "Lazada",
  TIKTOK_SHOP: "TikTok Shop",
  OTHER: "Khác",
};

const PROVIDER_OPTIONS: readonly ProviderType[] = ["SHOPEE", "LAZADA", "TIKTOK_SHOP", "OTHER"];

const ROLE_OPTIONS: readonly { readonly value: LinkRole; readonly label: string }[] = [
  { value: "HUB", label: "Hub" },
  { value: "DEAL", label: "Deal" },
];

type FormData = {
  campaignId: string;
  label: string;
  destinationUrl: string;
  provider: ProviderType;
  weight: string;
  countryCode: string;
  role: LinkRole;
  tags: string;
  isActive: boolean;
};

export function LinkForm({
  open,
  onClose,
  row,
  campaigns,
  defaultCampaignId,
  onSave,
}: LinkFormProps) {
  const { toast } = useToast();
  const [submitting, setSubmitting] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [form, setForm] = useState<FormData>(() => initialForm(row));

  const isCreate = row === null;

  useEffect(() => {
    setForm(initialForm(row));
    setErrors({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, row]);

  function initialForm(r: LinkRowView | null): FormData {
    const create = r === null;
    return {
      campaignId: create
        ? defaultCampaignId !== ""
          ? defaultCampaignId
          : (campaigns[0]?.id ?? "")
        : r.campaignId,
      label: create ? "" : r.label,
      destinationUrl: create ? "" : r.destinationUrl,
      provider: create ? "OTHER" : r.provider,
      countryCode: r?.countryCode ?? "",
      weight: create ? "0" : String(r.weight),
      role: create ? "DEAL" : r.role,
      tags: create ? "" : r.tags.join(", "),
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
        campaignId: form.campaignId,
        label: form.label,
        destinationUrl: form.destinationUrl,
        provider: form.provider,
        countryCode: form.countryCode,
        weight: Number(form.weight),
        role: form.role,
        tags: form.tags,
        isActive: form.isActive,
      };

      const result =
        row === null ? await linkCreateAction(raw) : await linkUpdateAction(row.id, raw);

      if (result.ok) {
        toast({
          kind: "success",
          message: isCreate ? `Đã tạo link ${form.label}.` : "Đã lưu thay đổi.",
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
      title={isCreate ? "Tạo link" : "Sửa link"}
      footer={footer}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Chiến dịch" htmlFor="form-campaignid" required error={errors.campaignId}>
          <Select
            id="form-campaignid"
            value={form.campaignId}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, campaignId: event.target.value }))
            }
            disabled={!isCreate}
            required
            invalid={errors.campaignId !== undefined}
          >
            <option value="" disabled>
              — Chọn chiến dịch —
            </option>
            {campaigns.map((campaign) => (
              <option key={campaign.id} value={campaign.id}>
                {campaign.slug} — {campaign.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Nhãn" htmlFor="form-label" required error={errors.label}>
          <Input
            id="form-label"
            value={form.label}
            onChange={handleChange("label")}
            maxLength={200}
            invalid={errors.label !== undefined}
          />
        </Field>
        <Field label="URL đích" htmlFor="form-destinationurl" required error={errors.destinationUrl}>
          <Input
            id="form-destinationurl"
            value={form.destinationUrl}
            onChange={handleChange("destinationUrl")}
            placeholder="https://example.com/"
            invalid={errors.destinationUrl !== undefined}
          />
        </Field>
        <Field label="Nền tảng" htmlFor="form-provider" error={errors.provider}>
          <Select
            id="form-provider"
            value={form.provider}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, provider: event.target.value as ProviderType }))
            }
            invalid={errors.provider !== undefined}
          >
            {PROVIDER_OPTIONS.map((provider) => (
              <option key={provider} value={provider}>
                {PROVIDER_LABELS[provider]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Quốc gia" htmlFor="form-country" error={errors.countryCode}
          hint="Nhập mã hai chữ cái như VN hoặc US. Để trống cho liên kết dùng chung.">
          <Input id="form-country" type="text" placeholder="Dùng chung" maxLength={2}
            value={form.countryCode} onChange={handleChange("countryCode")} autoComplete="off"
            invalid={errors.countryCode !== undefined} />
        </Field>
        <Field label="Trọng số" htmlFor="form-weight" error={errors.weight}>
          <Input
            id="form-weight"
            type="number"
            min={0}
            max={10000}
            step={1}
            value={form.weight}
            onChange={handleChange("weight")}
            invalid={errors.weight !== undefined}
          />
        </Field>
        <Field label="Vai trò" htmlFor="form-role" error={errors.role}>
          <Select
            id="form-role"
            value={form.role}
            onChange={(event) =>
              setForm((prev) => ({ ...prev, role: event.target.value as LinkRole }))
            }
            invalid={errors.role !== undefined}
          >
            {ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Thẻ" htmlFor="form-tags" error={errors.tags}>
          <Input
            id="form-tags"
            value={form.tags}
            onChange={handleChange("tags")}
            placeholder="Cách nhau bằng dấu phẩy, tối đa 32 thẻ."
            invalid={errors.tags !== undefined}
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
