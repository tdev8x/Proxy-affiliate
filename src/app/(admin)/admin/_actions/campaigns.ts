"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import { parseCampaignInput } from "@/lib/admin/campaign-schema";
import {
  createCampaign,
  setCampaignActive,
  updateCampaign,
  type CampaignActor,
} from "@/lib/admin/campaigns";

/**
 * Server Actions for the campaign contract (A4a). Each one calls
 * assertAdmin("campaign.write") as its FIRST statement, unwrapped — ".write" already implies
 * OWNER, matching _actions/maintenance.ts. Nothing else lives here: no env reads, no client
 * imports, no Prisma. This file is an auth + validation wrapper over lib/admin/campaigns.ts.
 *
 * assertAdmin throws "UNAUTHORIZED" on failure and that throw is deliberately NOT caught —
 * an unauthenticated call must abort rather than receive a friendly error. Only errors from
 * the mutation layer below the gate are caught, and the caught branch returns a constant
 * Vietnamese string (never the raw error, which could leak a connection string or stack).
 * currentActor resolves the session uid to the AdminUser email snapshot without putting
 * email into the signed session cookie.
 */

type ValidationFailure = { readonly ok: false; readonly errors: Readonly<Record<string, string>> };
type ActionFailure = { readonly ok: false; readonly error: string };

const ERR_SLUG_TAKEN = "Slug này đã được dùng.";
const ERR_SLUG_IMMUTABLE = "Không thể đổi slug sau khi tạo.";
const ERR_NOT_FOUND = "Không tìm thấy chiến dịch.";
const ERR_SAVE = "Không lưu được chiến dịch.";

/**
 * The session supplies the stable actor id; resolveActor performs the separate, narrow
 * AdminUser email lookup needed for the immutable audit snapshot. ipAddress/userAgent are
 * intentionally absent (see writeAuditLog deferral).
 */
async function currentActor(): Promise<CampaignActor> {
  return resolveActor(await assertAdmin("campaign.write"));
}

export async function createCampaignAction(
  raw: unknown,
): Promise<{ ok: true; id: string } | ValidationFailure | ActionFailure> {
  const actor = await currentActor();
  try {
    const parsed = parseCampaignInput(raw);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const result = await createCampaign(actor, parsed.value);
    if (!result.ok) {
      return { ok: false, error: result.reason === "SLUG_TAKEN" ? ERR_SLUG_TAKEN : ERR_SAVE };
    }
    return { ok: true, id: result.id };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function updateCampaignAction(
  id: string,
  raw: unknown,
): Promise<{ ok: true } | ValidationFailure | ActionFailure> {
  const actor = await currentActor();
  try {
    const parsed = parseCampaignInput(raw);
    if (!parsed.ok) {
      return { ok: false, errors: parsed.errors };
    }
    const result = await updateCampaign(actor, id, parsed.value);
    if (!result.ok) {
      if (result.reason === "SLUG_IMMUTABLE") {
        return { ok: false, error: ERR_SLUG_IMMUTABLE };
      }
      if (result.reason === "NOT_FOUND") {
        return { ok: false, error: ERR_NOT_FOUND };
      }
      return { ok: false, error: ERR_SAVE };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function setCampaignActiveAction(
  id: string,
  isActive: boolean,
): Promise<{ ok: true } | ActionFailure> {
  const actor = await currentActor();
  try {
    const result = await setCampaignActive(actor, id, isActive);
    if (!result.ok) {
      return { ok: false, error: ERR_NOT_FOUND };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}
