"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import {
  setSafeMode,
  updateSetting,
  type SettingActor,
} from "@/lib/admin/settings";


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
