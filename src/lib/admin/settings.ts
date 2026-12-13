import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/db/prisma";
import { invalidateSettingCache } from "@/lib/settings/read";
import { isSettingKey, parseStored, type SettingKey } from "@/lib/settings/registry";
import type { CampaignActor } from "@/lib/admin/campaigns";

export type SettingActor = CampaignActor;

export type SettingWriteReason = "UNKNOWN_KEY" | "INVALID_VALUE" | "DB_UNAVAILABLE";

export type SettingWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: SettingWriteReason };

export async function updateSetting(
  actor: SettingActor,
  key: string,
  value: unknown,
): Promise<SettingWriteResult> {
  if (!isSettingKey(key)) {
    return { ok: false, reason: "UNKNOWN_KEY" };
  }

  const normalized = parseStored(key, value);
  if (normalized === null) {
    return { ok: false, reason: "INVALID_VALUE" };
  }

  let result: SettingWriteResult = { ok: true };
  try {
    await getPrisma().$transaction(async (tx) => {
      const prev = await tx.systemSetting.findUnique({ where: { key } });

      await tx.systemSetting.upsert({
        where: { key },
        create: { key, valueJson: normalized as Prisma.InputJsonValue, updatedById: actor.actorId },
        update: { valueJson: normalized as Prisma.InputJsonValue, updatedById: actor.actorId },
      });

      const auditInput = {
        actorId: actor.actorId,
        actorEmail: actor.actorEmail,
        action: "setting.update" as const,
        entityType: "SystemSetting" as const,
        entityId: key,
        // Omit beforeJson entirely when there was no prior row, leaving the column SQL NULL.
        ...(prev !== null ? { beforeJson: prev.valueJson as Prisma.InputJsonValue } : {}),
        afterJson: normalized as Prisma.InputJsonValue,
      };

      await tx.adminAuditLog.create({ data: auditInput as Prisma.AdminAuditLogCreateInput });
    });
  } catch {
    result = { ok: false, reason: "DB_UNAVAILABLE" };
  }

  if (result.ok) {
    // Best-effort cache invalidation after commit; must not influence the returned result.
    await invalidateSettingCache(key);
  }

  return result;
}

export async function setSafeMode(
  actor: SettingActor,
  enabled: boolean,
  untilEpochSeconds: number,
): Promise<SettingWriteResult> {
  // A Server Action's arguments cross an untrusted boundary: the `boolean` type is erased at
  // runtime, so a malformed client could send "false" (truthy) or 1. Validate BOTH keys through
  // the registry — an unvalidated enabled would persist a value the read side rejects, leaving
  // Safe Mode silently OFF while the audit row claims ON.
  const normalizedEnabled = parseStored("safe_mode_enabled", enabled);
  if (normalizedEnabled === null) {
    return { ok: false, reason: "INVALID_VALUE" };
  }

  const normalizedUntil = parseStored("safe_mode_until", untilEpochSeconds);
  if (normalizedUntil === null) {
    return { ok: false, reason: "INVALID_VALUE" };
  }

  const targetEnabled = normalizedEnabled;
  const targetUntil = normalizedEnabled ? normalizedUntil : 0;

  let result: SettingWriteResult = { ok: true };
  try {
    await getPrisma().$transaction(async (tx) => {
      const keys: SettingKey[] = ["safe_mode_enabled", "safe_mode_until"];
      for (const key of keys) {
        const prev = await tx.systemSetting.findUnique({ where: { key } });
        const value: unknown = key === "safe_mode_enabled" ? targetEnabled : targetUntil;

        await tx.systemSetting.upsert({
          where: { key },
          create: { key, valueJson: value as Prisma.InputJsonValue, updatedById: actor.actorId },
          update: { valueJson: value as Prisma.InputJsonValue, updatedById: actor.actorId },
        });

        const auditInput = {
          actorId: actor.actorId,
          actorEmail: actor.actorEmail,
          action: "setting.update" as const,
          entityType: "SystemSetting" as const,
          entityId: key,
          ...(prev !== null ? { beforeJson: prev.valueJson as Prisma.InputJsonValue } : {}),
          afterJson: value as Prisma.InputJsonValue,
        };

        await tx.adminAuditLog.create({ data: auditInput as Prisma.AdminAuditLogCreateInput });
      }
    });
  } catch {
    result = { ok: false, reason: "DB_UNAVAILABLE" };
  }

  if (result.ok) {
    // Two cache invalidations after commit (cfgver +2); must not influence the result.
    await invalidateSettingCache("safe_mode_enabled");
    await invalidateSettingCache("safe_mode_until");
  }

  return result;
}
