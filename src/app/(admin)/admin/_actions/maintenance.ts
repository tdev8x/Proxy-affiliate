"use server";

import { assertAdmin } from "@/lib/admin/require-admin";
import {
  applyMaintenance,
  previewMaintenance,
  syncSettingsCache,
  type MaintenanceApplyResult,
  type MaintenancePreview,
  type SettingsSyncResult,
} from "@/lib/analytics/maintenance";


export async function previewMaintenanceAction(): Promise<
  { ok: true; preview: MaintenancePreview } | { ok: false; error: string }
> {
  await assertAdmin("admin.write");
  try {
    return { ok: true, preview: await previewMaintenance(new Date()) };
  } catch {
    return { ok: false, error: "Không đọc được trạng thái bảo trì." };
  }
}

export async function applyMaintenanceAction(): Promise<
  { ok: true; result: MaintenanceApplyResult } | { ok: false; error: string }
> {
  await assertAdmin("admin.write");
  try {
    return { ok: true, result: await applyMaintenance(new Date()) };
  } catch {
    return { ok: false, error: "Không áp dụng được bảo trì." };
  }
}

export async function syncSettingsCacheAction(): Promise<
  { ok: true; sync: SettingsSyncResult } | { ok: false; error: string }
> {
  await assertAdmin("admin.write");
  try {
    return { ok: true, sync: await syncSettingsCache() };
  } catch {
    return { ok: false, error: "Không đồng bộ được bộ đệm cấu hình." };
  }
}
