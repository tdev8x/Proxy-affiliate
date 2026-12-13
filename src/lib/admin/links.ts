import "server-only";

import { Prisma, type LinkRole, type ProviderType } from "@prisma/client";

import { getPrisma } from "@/lib/db/prisma";
import { writeAuditLog } from "@/lib/admin/audit";
import { hashDestinationUrl } from "@/lib/rotator/url-hash";
import type { LinkInput } from "@/lib/admin/link-schema";
import type { CampaignActor } from "@/lib/admin/campaigns";


export type LinkActor = CampaignActor;

export type LinkRow = {
  readonly id: string;
  readonly campaignId: string;
  readonly label: string;
  readonly destinationUrl: string;
  readonly provider: ProviderType;
  readonly countryCode: string | null;
  readonly weight: number;
  readonly isActive: boolean;
  readonly role: LinkRole;
  readonly tags: readonly string[];
  readonly archivedAt: Date | null;
  readonly createdAt: Date;
};

export const LINK_ROW_KEYS: readonly (keyof LinkRow)[] = [
  "id",
  "campaignId",
  "label",
  "destinationUrl",
  "provider",
  "countryCode",
  "weight",
  "isActive",
  "role",
  "tags",
  "archivedAt",
  "createdAt",
];

type EditableFields = {
  label: string;
  destinationUrl: string;
  provider: ProviderType;
  countryCode: string | null;
  weight: number;
  isActive: boolean;
  role: LinkRole;
  tags: string[];
};

function editableFields(row: EditableFields): EditableFields {
  return {
    label: row.label,
    destinationUrl: row.destinationUrl,
    provider: row.provider,
    countryCode: row.countryCode,
    weight: row.weight,
    isActive: row.isActive,
    role: row.role,
    tags: row.tags,
  };
}

function isUniqueUrlViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export async function listLinks(campaignId: string): Promise<LinkRow[]> {
  const rows = await getPrisma().affiliateLink.findMany({
    where: { campaignId },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      campaignId: true,
      label: true,
      destinationUrl: true,
      provider: true,
      countryCode: true,
      weight: true,
      isActive: true,
      role: true,
      tags: true,
      archivedAt: true,
      createdAt: true,
    },
  });

  return rows.map((row) => ({
    id: row.id,
    campaignId: row.campaignId,
    label: row.label,
    destinationUrl: row.destinationUrl,
    provider: row.provider,
    countryCode: row.countryCode,
    weight: row.weight,
    isActive: row.isActive,
    role: row.role,
    tags: row.tags,
    archivedAt: row.archivedAt,
    createdAt: row.createdAt,
  }));
}

export async function createLink(
  actor: LinkActor,
  input: LinkInput,
): Promise<{ ok: true; id: string } | { ok: false; reason: "CAMPAIGN_NOT_FOUND" | "DUPLICATE_URL" }> {
  const prisma = getPrisma();

  const campaign = await prisma.campaign.findUnique({
    where: { id: input.campaignId },
    select: { id: true },
  });
  if (campaign === null) {
    return { ok: false, reason: "CAMPAIGN_NOT_FOUND" };
  }

  const urlHash = hashDestinationUrl(input.destinationUrl);

  let created;
  try {
    created = await prisma.affiliateLink.create({
      data: {
        campaignId: input.campaignId,
        label: input.label,
        destinationUrl: input.destinationUrl,
        urlHash,
        provider: input.provider,
        countryCode: input.countryCode,
        weight: input.weight,
        isActive: input.isActive,
        role: input.role,
        tags: [...input.tags],
        archivedAt: null,
      },
    });
  } catch (error) {
    if (isUniqueUrlViolation(error)) {
      return { ok: false, reason: "DUPLICATE_URL" };
    }
    throw error;
  }

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: "link.create",
    entityType: "AffiliateLink",
    entityId: created.id,
    before: null,
    after: editableFields(created),
  });

  return { ok: true, id: created.id };
}

export async function updateLink(
  actor: LinkActor,
  id: string,
  input: LinkInput,
): Promise<
  { ok: true } | { ok: false; reason: "NOT_FOUND" | "CAMPAIGN_NOT_FOUND" | "LINK_CAMPAIGN_IMMUTABLE" | "DUPLICATE_URL" }
> {
  const prisma = getPrisma();

  const existing = await prisma.affiliateLink.findUnique({ where: { id } });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  const campaign = await prisma.campaign.findUnique({
    where: { id: input.campaignId },
    select: { id: true },
  });
  if (campaign === null) {
    return { ok: false, reason: "CAMPAIGN_NOT_FOUND" };
  }

  if (input.campaignId !== existing.campaignId) {
    return { ok: false, reason: "LINK_CAMPAIGN_IMMUTABLE" };
  }

  const before = editableFields(existing);
  const urlHash =
    input.destinationUrl === existing.destinationUrl
      ? existing.urlHash
      : hashDestinationUrl(input.destinationUrl);

  let updated;
  try {
    updated = await prisma.affiliateLink.update({
      where: { id },
      data: {
        label: input.label,
        destinationUrl: input.destinationUrl,
        urlHash,
        provider: input.provider,
        countryCode: input.countryCode,
        weight: input.weight,
        isActive: input.isActive,
        role: input.role,
        tags: [...input.tags],
      },
    });
  } catch (error) {
    if (isUniqueUrlViolation(error)) {
      return { ok: false, reason: "DUPLICATE_URL" };
    }
    throw error;
  }

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: "link.update",
    entityType: "AffiliateLink",
    entityId: id,
    before,
    after: editableFields(updated),
  });

  return { ok: true };
}

export async function setLinkActive(
  actor: LinkActor,
  id: string,
  isActive: boolean,
): Promise<{ ok: true } | { ok: false; reason: "NOT_FOUND" }> {
  const prisma = getPrisma();

  const existing = await prisma.affiliateLink.findUnique({
    where: { id },
    select: { id: true, isActive: true },
  });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  const updated = await prisma.affiliateLink.update({
    where: { id },
    data: { isActive },
  });

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: isActive ? "link.activate" : "link.deactivate",
    entityType: "AffiliateLink",
    entityId: id,
    before: { isActive: existing.isActive },
    after: { isActive: updated.isActive },
  });

  return { ok: true };
}

export async function setLinkArchived(
  actor: LinkActor,
  id: string,
  archived: boolean,
): Promise<{ ok: true } | { ok: false; reason: "NOT_FOUND" }> {
  const prisma = getPrisma();

  const existing = await prisma.affiliateLink.findUnique({
    where: { id },
    select: { id: true, archivedAt: true },
  });
  if (existing === null) {
    return { ok: false, reason: "NOT_FOUND" };
  }

  const updated = await prisma.affiliateLink.update({
    where: { id },
    data: { archivedAt: archived ? new Date() : null },
  });

  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action: archived ? "link.archive" : "link.restore",
    entityType: "AffiliateLink",
    entityId: id,
    before: { archivedAt: existing.archivedAt },
    after: { archivedAt: updated.archivedAt },
  });

  return { ok: true };
}
