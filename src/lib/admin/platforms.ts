import "server-only";

import { getPrisma } from "@/lib/db/prisma";
import { writeAuditLog } from "@/lib/admin/audit";
import type { SettingActor } from "@/lib/admin/settings";

export const PLATFORM_PROVIDER_ORDER = ["SHOPEE", "LAZADA", "TIKTOK_SHOP", "OTHER"] as const;

export type PlatformProvider = (typeof PLATFORM_PROVIDER_ORDER)[number];

export type PlatformProfileView = {
  readonly provider: PlatformProvider;
  readonly isEnabled: boolean;
  readonly trafficWeight: number;
  readonly updatedAt: string; // ISO, crosses the RSC boundary as a primitive
};

export type PlatformWriteResult =
  | { ok: true }
  | { ok: false; reason: "INVALID_PROVIDER" | "INVALID_ENABLED" | "INVALID_WEIGHT" | "NOT_FOUND" | "DB_UNAVAILABLE" };

function isPlatformProvider(value: unknown): value is PlatformProvider {
  return typeof value === "string" && PLATFORM_PROVIDER_ORDER.includes(value as PlatformProvider);
}

function isValidEnabled(value: unknown): value is boolean {
  return typeof value === "boolean";
}

function isValidWeight(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000;
}

function providerIndex(provider: PlatformProvider): number {
  return PLATFORM_PROVIDER_ORDER.indexOf(provider);
}

/** Explicit select — only the four fields the platform UI renders cross to RSC. */
export async function listPlatformProfiles(): Promise<readonly PlatformProfileView[]> {
  const rows = await getPrisma().platformProfile.findMany({
    select: {
      provider: true,
      isEnabled: true,
      trafficWeight: true,
      updatedAt: true,
    },
  });

  const ordered = [...rows].sort((left, right) => providerIndex(left.provider) - providerIndex(right.provider));

  return ordered.map((row) => ({
    provider: row.provider as PlatformProvider,
    isEnabled: row.isEnabled,
    trafficWeight: row.trafficWeight,
    updatedAt: row.updatedAt.toISOString(),
  }));
}

export async function setPlatformEnabled(
  actor: SettingActor,
  provider: PlatformProvider,
  enabled: boolean,
): Promise<PlatformWriteResult> {
  if (!isPlatformProvider(provider)) {
    return { ok: false, reason: "INVALID_PROVIDER" };
  }
  if (!isValidEnabled(enabled)) {
    return { ok: false, reason: "INVALID_ENABLED" };
  }

  const prisma = getPrisma();

  const existing = await prisma.platformProfile.findUnique({
    where: { provider },
    select: { isEnabled: true },
  });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  let updated;
  try {
    updated = await prisma.platformProfile.update({
      where: { provider },
      data: { isEnabled: enabled },
    });
  } catch {
    return { ok: false, reason: "DB_UNAVAILABLE" };
  }

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: enabled ? "platform.enable" : "platform.disable",
    entityType: "PlatformProfile",
    entityId: provider,
    before: { isEnabled: existing.isEnabled },
    after: { isEnabled: updated.isEnabled },
  });

  return { ok: true };
}

export async function setPlatformWeight(
  actor: SettingActor,
  provider: PlatformProvider,
  weight: number,
): Promise<PlatformWriteResult> {
  if (!isPlatformProvider(provider)) {
    return { ok: false, reason: "INVALID_PROVIDER" };
  }
  if (!isValidWeight(weight)) {
    return { ok: false, reason: "INVALID_WEIGHT" };
  }

  const prisma = getPrisma();

  const existing = await prisma.platformProfile.findUnique({
    where: { provider },
    select: { trafficWeight: true },
  });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  let updated;
  try {
    updated = await prisma.platformProfile.update({
      where: { provider },
      data: { trafficWeight: weight },
    });
  } catch {
    return { ok: false, reason: "DB_UNAVAILABLE" };
  }

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: "platform.weight.update",
    entityType: "PlatformProfile",
    entityId: provider,
    before: { trafficWeight: existing.trafficWeight },
    after: { trafficWeight: updated.trafficWeight },
  });

  return { ok: true };
}

// No cache invalidation: PlatformProfile is not read through the settings cache.
