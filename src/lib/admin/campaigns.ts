import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/db/prisma";
import { writeAuditLog } from "@/lib/admin/audit";
import type { CampaignInput } from "@/lib/admin/campaign-schema";

/**
 * Testable campaign mutation layer. Every function takes the actor explicitly
 * ({ actorId, actorEmail }) so nothing here reads a cookie — the Server Actions in
 * _actions/campaigns.ts are one-liners over these, and the probe calls them directly with
 * a synthetic actor.
 *
 * There is deliberately NO deleteCampaign export. Campaign has no hard delete: an
 * AffiliateLink.campaignId is onDelete: Restrict, so removing a campaign either throws or
 * orphans its links. Deactivation (setCampaignActive) is the only removal, and a later
 * prompt must not be tempted to misuse a delete helper.
 *
 * Each write runs on the shared getPrisma() client with no transaction spanning the audit
 * call: the campaign row and the audit row are independent, and a rolled-back mutation with
 * a committed audit row would be a lie in the other direction.
 */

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

/** The exact key set a CampaignRow crosses the RSC boundary with. Probes assert this. */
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

/** The editable field subset carried into audit before/after payloads. */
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

/** Explicit select — never the whole row. Only fields the list UI renders cross to RSC. */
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

  // A changed slug silently breaks every /r/<slug> link already in the wild, and there is
  // no redirect table to absorb it. Reject BEFORE any write.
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
