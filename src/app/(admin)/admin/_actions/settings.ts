"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import {
  setSafeMode,
  updateSetting,
  type SettingActor,
} from "@/lib/admin/settings";

/**
 * Server Actions for the settings WRITE contract (A6b.1). Each action calls
 * assertAdmin("setting.write") as its FIRST statement, unwrapped — ".write" already implies
 * OWNER. Nothing else lives here: no env reads, no client imports, no Prisma. This file is an
 * auth + delegation wrapper over lib/admin/settings.ts.
 *
 * assertAdmin throws "UNAUTHORIZED" on failure and that throw is deliberately NOT caught. Only
 * errors from the service layer below the gate are caught, and the caught branch returns a
 * constant Vietnamese string (never the raw error, which could leak a connection string or
 * stack).
 */

const ERR_UNKNOWN_KEY = "Khóa cài đặt không hợp lệ.";
const ERR_INVALID_VALUE = "Giá trị cài đặt không hợp lệ.";
const ERR_SAVE = "Không lưu được cài đặt.";

export async function settingUpdateAction(
  key: string,
  value: unknown,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor: SettingActor = await resolveActor(await assertAdmin("setting.write"));
  try {
    const result = await updateSetting(actor, key, value);
    if (!result.ok) {
      if (result.reason === "UNKNOWN_KEY") {
        return { ok: false, error: ERR_UNKNOWN_KEY };
      }
      if (result.reason === "INVALID_VALUE") {
        return { ok: false, error: ERR_INVALID_VALUE };
      }
      return { ok: false, error: ERR_SAVE };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}

export async function safeModeToggleAction(
  enabled: boolean,
  untilEpochSeconds: number,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const actor: SettingActor = await resolveActor(await assertAdmin("setting.write"));
  try {
    const result = await setSafeMode(actor, enabled, untilEpochSeconds);
    if (!result.ok) {
      if (result.reason === "UNKNOWN_KEY") {
        return { ok: false, error: ERR_UNKNOWN_KEY };
      }
      if (result.reason === "INVALID_VALUE") {
        return { ok: false, error: ERR_INVALID_VALUE };
      }
      return { ok: false, error: ERR_SAVE };
    }
    return { ok: true };
  } catch {
    return { ok: false, error: ERR_SAVE };
  }
}
