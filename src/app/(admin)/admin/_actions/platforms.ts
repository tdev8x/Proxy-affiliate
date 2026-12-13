"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import {
  setPlatformEnabled,
  setPlatformWeight,
  type PlatformProvider,
} from "@/lib/admin/platforms";
import type { SettingActor } from "@/lib/admin/settings";

/**
 * Server Actions for the PlatformProfile WRITE contract (A6c). Each action calls
 * assertAdmin("setting.write") as its FIRST statement, unwrapped — ".write" already implies
 * OWNER. Nothing else lives here: no env reads, no client imports, no Prisma. This file is an
 * auth + delegation wrapper over lib/admin/platforms.ts.
 *
 * assertAdmin throws "UNAUTHORIZED" on failure and that throw is deliberately NOT caught.
 * Only errors from the service layer below the gate are caught, and the caught branch returns
 * a constant Vietnamese string (never the raw error, which could leak a connection string or
 * stack).
 */

const ERR_PROVIDER = "Nền tảng không hợp lệ.";
const ERR_VALUE = "Giá trị không hợp lệ.";
const ERR_NOT_FOUND = "Không tìm thấy cấu hình nền tảng.";
const ERR_SAVE = "Không lưu được cấu hình nền tảng.";

export async function platformSetEnabledAction(
  provider: PlatformProvider,
  enabled: boolean,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor: SettingActor = await resolveActor(await assertAdmin("setting.write"));
  try {
    const result = await setPlatformEnabled(actor, provider, enabled);
    if (!result.ok) {
      if (result.reason === "INVALID_PROVIDER") {
        return { ok: false, error: ERR_PROVIDER };
      }
      if (result.reason === "INVALID_ENABLED" || result.reason === "INVALID_WEIGHT") {
        return { ok: false, error: ERR_VALUE };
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

export async function platformSetWeightAction(
  provider: PlatformProvider,
  weight: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor: SettingActor = await resolveActor(await assertAdmin("setting.write"));
  try {
    const result = await setPlatformWeight(actor, provider, weight);
    if (!result.ok) {
      if (result.reason === "INVALID_PROVIDER") {
        return { ok: false, error: ERR_PROVIDER };
      }
      if (result.reason === "INVALID_ENABLED" || result.reason === "INVALID_WEIGHT") {
        return { ok: false, error: ERR_VALUE };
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
