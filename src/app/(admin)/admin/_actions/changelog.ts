"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import {
  createChangelogEntry,
  deleteChangelogEntry,
  setChangelogPublished,
  updateChangelogEntry,
  type ChangelogWriteResult,
} from "@/lib/admin/changelog";

/**
 * Server Actions for the /admin/changelog write contract (A8d). Each action calls
 * assertAdmin("changelog.write") as its FIRST statement, unwrapped — ".write" already implies
 * OWNER. Nothing else lives here: no Prisma, no sanitize-html, no env reads, no client
 * imports. This file is an auth + delegation wrapper over lib/admin/changelog.ts.
 *
 * assertAdmin throws "UNAUTHORIZED" on failure and that throw is deliberately NOT caught.
 * Only errors from the service layer below the gate are caught, and the caught branch returns
 * a constant Vietnamese string (never the raw error, which could leak a connection string or
 * stack).
 */

const ERR_INVALID = "Nội dung changelog không hợp lệ.";
const ERR_NOT_FOUND = "Không tìm thấy bản ghi changelog.";
const ERR_SAVE = "Không lưu được changelog.";

function toError(reason: "INVALID_INPUT" | "NOT_FOUND" | "SAVE_FAILED"): string {
  if (reason === "INVALID_INPUT") {
    return ERR_INVALID;
  }
  if (reason === "NOT_FOUND") {
    return ERR_NOT_FOUND;
  }
  return ERR_SAVE;
}

function toResult(result: ChangelogWriteResult): { ok: true } | { ok: false; error: string } {
  if (result.ok) {
    return { ok: true };
  }
  return { ok: false, error: toError(result.reason) };
}

export async function changelogCreateAction(
  title: unknown,
  bodyHtml: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await resolveActor(await assertAdmin("changelog.write"));
  try {
    return toResult(await createChangelogEntry(actor, title, bodyHtml));
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function changelogUpdateAction(
  id: unknown,
  title: unknown,
  bodyHtml: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await resolveActor(await assertAdmin("changelog.write"));
  try {
    return toResult(await updateChangelogEntry(actor, id, title, bodyHtml));
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function changelogPublishAction(
  id: unknown,
  published: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await resolveActor(await assertAdmin("changelog.write"));
  try {
    return toResult(await setChangelogPublished(actor, id, published));
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function changelogDeleteAction(
  id: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor = await resolveActor(await assertAdmin("changelog.write"));
  try {
    return toResult(await deleteChangelogEntry(actor, id));
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}
