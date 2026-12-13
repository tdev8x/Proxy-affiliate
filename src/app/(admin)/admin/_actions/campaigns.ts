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


type ValidationFailure = { readonly ok: false; readonly errors: Readonly<Record<string, string>> };
type ActionFailure = { readonly ok: false; readonly error: string };

const ERR_SLUG_TAKEN = "Slug này đã được dùng.";
const ERR_SLUG_IMMUTABLE = "Không thể đổi slug sau khi tạo.";
const ERR_NOT_FOUND = "Không tìm thấy chiến dịch.";
const ERR_SAVE = "Không lưu được chiến dịch.";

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
