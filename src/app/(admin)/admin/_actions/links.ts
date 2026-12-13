"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import { parseLinkInput } from "@/lib/admin/link-schema";
import {
  createLink,
  setLinkActive,
  setLinkArchived,
  updateLink,
  type LinkActor,
} from "@/lib/admin/links";

/**
 * Server Actions for the AffiliateLink contract (A5a). Each one calls
 * assertAdmin("link.write") as its FIRST statement, unwrapped — ".write" already implies
 * OWNER. Nothing else lives here: no env reads, no client imports, no Prisma. This file is an
 * auth + validation wrapper over lib/admin/links.ts.
 *
 * assertAdmin throws "UNAUTHORIZED" on failure and that throw is deliberately NOT caught — an
 * unauthenticated call must abort rather than receive a friendly error. Only errors from the
 * mutation layer below the gate are caught, and the caught branch returns a constant
 * Vietnamese string (never the raw error, which could leak a connection string or stack).
 * resolveActor resolves the session uid to the AdminUser email snapshot without putting email
 * into the signed session cookie.
 */

type ValidationFailure = { readonly ok: false; readonly errors: Readonly<Record<string, string>> };
type ActionFailure = { readonly ok: false; readonly error: string };

const ERR_DUPLICATE_URL = "URL này đã tồn tại trong chiến dịch.";
const ERR_LINK_CAMPAIGN_IMMUTABLE = "Không thể chuyển link sang chiến dịch khác.";
const ERR_NOT_FOUND = "Không tìm thấy link.";
const ERR_CAMPAIGN_NOT_FOUND = "Không tìm thấy chiến dịch.";
const ERR_SAVE = "Không lưu được link.";

export async function linkCreateAction(
  raw: unknown,
): Promise<{ ok: true; id: string } | ValidationFailure | ActionFailure> {
  const actor: LinkActor = await resolveActor(await assertAdmin("link.write"));
  try {
    const parsed = parseLinkInput(raw);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const result = await createLink(actor, parsed.value);
    if (!result.ok) {
      if (result.reason === "DUPLICATE_URL") {
        return { ok: false, error: ERR_DUPLICATE_URL };
      }
      if (result.reason === "CAMPAIGN_NOT_FOUND") {
        return { ok: false, error: ERR_CAMPAIGN_NOT_FOUND };
      }
      return { ok: false, error: ERR_SAVE };
    }
    return { ok: true, id: result.id };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function linkUpdateAction(
  id: string,
  raw: unknown,
): Promise<{ ok: true } | ValidationFailure | ActionFailure> {
  const actor: LinkActor = await resolveActor(await assertAdmin("link.write"));
  try {
    const parsed = parseLinkInput(raw);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const result = await updateLink(actor, id, parsed.value);
    if (!result.ok) {
      if (result.reason === "DUPLICATE_URL") {
        return { ok: false, error: ERR_DUPLICATE_URL };
      }
      if (result.reason === "LINK_CAMPAIGN_IMMUTABLE") {
        return { ok: false, error: ERR_LINK_CAMPAIGN_IMMUTABLE };
      }
      if (result.reason === "NOT_FOUND") {
        return { ok: false, error: ERR_NOT_FOUND };
      }
      if (result.reason === "CAMPAIGN_NOT_FOUND") {
        return { ok: false, error: ERR_CAMPAIGN_NOT_FOUND };
      }
      return { ok: false, error: ERR_SAVE };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function linkSetArchivedAction(
  id: string,
  archived: boolean,
): Promise<{ ok: true } | ActionFailure> {
  const actor: LinkActor = await resolveActor(await assertAdmin("link.write"));
  try {
    const result = await setLinkArchived(actor, id, archived);
    if (!result.ok) {
      return { ok: false, error: ERR_NOT_FOUND };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function linkSetActiveAction(
  id: string,
  isActive: boolean,
): Promise<{ ok: true } | ActionFailure> {
  const actor: LinkActor = await resolveActor(await assertAdmin("link.write"));
  try {
    const result = await setLinkActive(actor, id, isActive);
    if (!result.ok) {
      return { ok: false, error: ERR_NOT_FOUND };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}
