import { z } from "zod";

/**
 * Pure parser for the /admin/audit query string.
 *
 * One zod schema per field, each parsed with safeParse and a hard-coded fallback: bad input
 * never throws to the UI, it just falls back to a default. This module is imported by the
 * RSC page (server) and by the static probe (plain node via tsx), so it must stay free of
 * server-only / DB / next-headers imports.
 *
 * Index rationale:
 * - days is restricted to 1 / 7 / 30: a [createdAt] range filter is always present, so the
 *   entityType / action / entityId / actor filters only ever ride on the range.
 * - entityType + entityId together hit the [entityType, entityId] index; applied alone they
 *   scan, which the page only permits when paired with the range (days always has a value).
 */

export const AUDIT_ENTITY_TYPES = ["Campaign", "AffiliateLink", "PlatformProfile"] as const;

export const AUDIT_ACTIONS = [
  "campaign.create",
  "campaign.update",
  "campaign.activate",
  "campaign.archive",
  "link.create",
  "link.update",
  "link.activate",
  "link.deactivate",
  "link.archive",
  "link.restore",
  "platform.enable",
  "platform.disable",
  "platform.weight.update",
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];
export type AuditAction = (typeof AUDIT_ACTIONS)[number];

export type AuditQuery = {
  readonly days: 1 | 7 | 30;
  readonly entityType: AuditEntityType | null;
  readonly action: AuditAction | null;
  readonly entityId: string | null;
  readonly actor: string | null;
  readonly limit: number;
  readonly cursor: string | null;
};

type RawParams = Record<string, string | string[] | undefined>;

/** Next serialises repeated params as arrays; a single value is the common case. */
function firstValue(value: string | string[] | undefined): string | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw === undefined || raw === "" ? undefined : raw;
}

const daysSchema = z.enum(["1", "7", "30"]).transform((value) => Number(value) as 1 | 7 | 30);
const entityTypeSchema = z.enum(AUDIT_ENTITY_TYPES);
const actionSchema = z.enum(AUDIT_ACTIONS);
const entityIdSchema = z.string().min(1).max(32);
const actorSchema = z.string().email().max(254);
const limitSchema = z.coerce.number().int();
const cursorSchema = z.string().min(1).max(256);

const DEFAULT_DAYS = 7 as const;
const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

export function parseAuditQuery(searchParams: RawParams): AuditQuery {
  const params: RawParams = searchParams ?? {};

  const daysParsed = daysSchema.safeParse(firstValue(params.days));
  const days = daysParsed.success ? daysParsed.data : DEFAULT_DAYS;

  const entityTypeParsed = entityTypeSchema.safeParse(firstValue(params.entityType));
  const entityType = entityTypeParsed.success ? entityTypeParsed.data : null;

  const actionParsed = actionSchema.safeParse(firstValue(params.action));
  const action = actionParsed.success ? actionParsed.data : null;

  const entityIdParsed = entityIdSchema.safeParse(firstValue(params.entityId));
  const entityId = entityIdParsed.success ? entityIdParsed.data : null;

  const actorParsed = actorSchema.safeParse(firstValue(params.actor));
  const actor = actorParsed.success ? actorParsed.data : null;

  const limitParsed = limitSchema.safeParse(firstValue(params.limit));
  const limitRaw = limitParsed.success ? limitParsed.data : DEFAULT_LIMIT;
  const limit = Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(limitRaw)));

  const cursorParsed = cursorSchema.safeParse(firstValue(params.cursor));
  const cursor = cursorParsed.success ? cursorParsed.data : null;

  return { days, entityType, action, entityId, actor, limit, cursor };
}
