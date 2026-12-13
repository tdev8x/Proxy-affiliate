import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/db/prisma";
import { writeAuditLog } from "@/lib/admin/audit";
import type { CampaignInput } from "@/lib/admin/campaign-schema";


export type CampaignActor = {
  readonly actorId: string | null;
  readonly actorEmail: string;
};

export type CampaignRow = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly timezone: string;
  readonly startAt: Date | null;
  readonly endAt: Date | null;
  readonly fallbackUrl: string | null;
  readonly preferredTags: readonly string[];
  readonly isActive: boolean;
  readonly createdAt: Date;
  readonly linkCount: number;
};

export const CAMPAIGN_ROW_KEYS: readonly (keyof CampaignRow)[] = [
  "id",
  "slug",
  "name",
  "timezone",
  "startAt",
  "endAt",
  "fallbackUrl",
  "preferredTags",
  "isActive",
  "createdAt",
  "linkCount",
];

type EditableFields = {
  slug: string;
  name: string;
  timezone: string;
  startAt: Date | null;
  endAt: Date | null;
  fallbackUrl: string | null;
  preferredTags: string[];
  isActive: boolean;
};

function editableFields(row: EditableFields): EditableFields {
  return {
    slug: row.slug,
    name: row.name,
    timezone: row.timezone,
    startAt: row.startAt,
    endAt: row.endAt,
    fallbackUrl: row.fallbackUrl,
    preferredTags: row.preferredTags,
    isActive: row.isActive,
  };
}

function isUniqueSlugViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function listCampaigns(): Promise<CampaignRow[]> {
  const rows = await getPrisma().campaign.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      slug: true,
      name: true,
      timezone: true,
      startAt: true,
      endAt: true,
      fallbackUrl: true,
      preferredTags: true,
      isActive: true,
      createdAt: true,
      _count: { select: { links: true } },
    },
  });

  return rows.map((row) => ({
    id: row.id,
    slug: row.slug,
    name: row.name,
    timezone: row.timezone,
    startAt: row.startAt,
    endAt: row.endAt,
    fallbackUrl: row.fallbackUrl,
    preferredTags: row.preferredTags,
    isActive: row.isActive,
    createdAt: row.createdAt,
    linkCount: row._count.links,
  }));
}

export async function createCampaign(
  actor: CampaignActor,
  input: CampaignInput,
): Promise<{ ok: true; id: string } | { ok: false; reason: "SLUG_TAKEN" }> {
  const prisma = getPrisma();

  let created;
  try {
    created = await prisma.campaign.create({
      data: {
        slug: input.slug,
        name: input.name,
        timezone: input.timezone,
        startAt: input.startAt,
        endAt: input.endAt,
        fallbackUrl: input.fallbackUrl,
        preferredTags: [...input.preferredTags],
        isActive: input.isActive,
      },
    });
  } catch (error) {
    if (isUniqueSlugViolation(error)) {
      return { ok: false, reason: "SLUG_TAKEN" };
    }
    throw error;
  }

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: "campaign.create",
    entityType: "Campaign",
    entityId: created.id,
    before: null,
    after: editableFields(created),
  });

  return { ok: true, id: created.id };
}

export async function updateCampaign(
  actor: CampaignActor,
  id: string,
  input: CampaignInput,
): Promise<{ ok: true } | { ok: false; reason: "NOT_FOUND" | "SLUG_IMMUTABLE" | "SLUG_TAKEN" }> {
  const prisma = getPrisma();

  const existing = await prisma.campaign.findUnique({ where: { id } });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  if (input.slug !== existing.slug) {
    return { ok: false, reason: "SLUG_IMMUTABLE" };
  }

  const before = editableFields(existing);

  let updated;
  try {
    updated = await prisma.campaign.update({
      where: { id },
      data: {
        name: input.name,
        timezone: input.timezone,
        startAt: input.startAt,
        endAt: input.endAt,
        fallbackUrl: input.fallbackUrl,
        preferredTags: [...input.preferredTags],
        isActive: input.isActive,
      },
    });
  } catch (error) {
    if (isUniqueSlugViolation(error)) {
      return { ok: false, reason: "SLUG_TAKEN" };
    }
    throw error;
  }

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: "campaign.update",
    entityType: "Campaign",
    entityId: id,
    before,
    after: editableFields(updated),
  });

  return { ok: true };
}

export async function setCampaignActive(
  actor: CampaignActor,
  id: string,
  isActive: boolean,
): Promise<{ ok: true } | { ok: false; reason: "NOT_FOUND" }> {
  const prisma = getPrisma();

  const existing = await prisma.campaign.findUnique({
    where: { id },
    select: { id: true, isActive: true },
  });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  const updated = await prisma.campaign.update({
    where: { id },
    data: { isActive },
  });

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: isActive ? "campaign.activate" : "campaign.archive",
    entityType: "Campaign",
    entityId: id,
    before: { isActive: existing.isActive },
    after: { isActive: updated.isActive },
  });

  return { ok: true };
}
