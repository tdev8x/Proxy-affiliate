"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field } from "@/components/ui/Field";
import { Input } from "@/components/ui/Input";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/Toast";

import { changelogCreateAction, changelogUpdateAction } from "../_actions/changelog";
import type { ChangelogRowView } from "./ChangelogTable";

export interface ChangelogEditorProps {
  readonly open: boolean;
  readonly row: ChangelogRowView | null;
  readonly onClose: () => void;
  readonly onSaved: () => void;
}

const TITLE_MAX = 160; // code points, matches the server's VarChar(160) rule
const BODY_MAX = 20_000; // UTF-16 units of raw input, matches the product cap

const PREVIEW_CAPTION = "Xem trước dạng văn bản — HTML sẽ được làm sạch khi lưu.";
const STORED_CAPTION = "Nội dung đã lưu (đã làm sạch) — hiển thị dạng văn bản.";

const ERR_TITLE_REQUIRED = "Tiêu đề không được để trống.";
const ERR_TITLE_TOO_LONG = `Tiêu đề tối đa ${TITLE_MAX} ký tự.`;
const ERR_BODY_TOO_LONG = `Nội dung tối đa ${BODY_MAX} ký tự.`;

type FieldErrors = { title?: string; body?: string };

export function ChangelogEditor({ open, row, onClose, onSaved }: ChangelogEditorProps) {
  const { toast } = useToast();
  const isCreate = row === null;

  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle(row === null ? "" : row.title);
    setBody(row === null ? "" : row.bodyHtml);
    setErrors({});
    setSubmitting(false);
  }, [open, row]);

  function validate(): FieldErrors {
    const next: FieldErrors = {};
    const trimmed = title.trim();
    if (trimmed.length === 0) {
      next.title = ERR_TITLE_REQUIRED;
    } else if ([...trimmed].length > TITLE_MAX) {
      next.title = ERR_TITLE_TOO_LONG;
    }
    if (body.length > BODY_MAX) {
      next.body = ERR_BODY_TOO_LONG;
    }
    return next;
  }

  async function submit(): Promise<void> {
    const found = validate();
    setErrors(found);
    if (found.title !== undefined || found.body !== undefined) {
      return;
    }
    setSubmitting(true);
    try {
      const result =
        row === null
          ? await changelogCreateAction(title, body)
          : await changelogUpdateAction(row.id, title, body);
      if (result.ok) {
        toast({
          kind: "success",
          message: isCreate ? "Đã tạo bản ghi changelog." : "Đã lưu thay đổi changelog.",
        });
        onSaved();
      } else {
        // Constant Vietnamese string from the action — never a raw error/message.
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
      <Button variant="primary" loading={submitting} disabled={submitting} onClick={() => void submit()}>
        Lưu
      </Button>
    </div>
  );

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!submitting) onClose();
      }}
      title={isCreate ? "Tạo bản ghi changelog" : "Sửa bản ghi changelog"}
      footer={footer}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <Field label="Tiêu đề" htmlFor="changelog-title" required error={errors.title}>
          <Input
            id="changelog-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            maxLength={TITLE_MAX}
            disabled={submitting}
          />
        </Field>

        <Field label="Nội dung (HTML)" htmlFor="changelog-body" error={errors.body}>
          <Textarea
            id="changelog-body"
            className="min-h-48 font-mono"
            value={body}
            onChange={(event) => setBody(event.target.value)}
            disabled={submitting}
          />
        </Field>

        <div className="space-y-1">
          <p className="text-xs font-medium text-content-muted">{PREVIEW_CAPTION}</p>
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-card border border-border bg-surface-sunken px-3 py-2 text-xs text-content">
            {body}
          </pre>
        </div>

        {!isCreate && row !== null ? (
          <div className="space-y-1">
            <p className="text-xs font-medium text-content-muted">{STORED_CAPTION}</p>
            <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-card border border-border bg-surface-sunken px-3 py-2 text-xs text-content">
              {row.bodyHtml}
            </pre>
          </div>
        ) : null}
      </form>
    </Dialog>
  );
}
