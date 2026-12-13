import { z } from "zod";

/**
 * Pure parser for the /admin/logs query string.
 *
 * One zod schema per field, each parsed with safeParse and a hard-coded fallback: bad input
 * never throws to the UI, it just falls back to a default. This module is imported by the
 * RSC page (server) and by the static probe (plain node via tsx), so it must stay free of
 * server-only / DB / next-headers imports.
 *
 * Rules that fall out of the ClickLog index table:
 * - days is restricted to 1 / 7 / 30 (a range filter always exists; [createdAt] index).
 * - country and reason only ever ride on the range filter — a lone country/reason filter
 *   without a createdAt range has no supporting index. Because days always has a value,
 *   this reduces to "they are always applied alongside the range", which the page honours.
 */

export type LogStage = "REQUEST" | "LANDING_VIEW" | "REDIRECT";

export const REJECT_REASONS = [
  "NONE",
  "BOT_UA",
  "BOT_HEADERS",
  "RATE_LIMIT",
  "NO_CAMPAIGN",
  "OUT_OF_WINDOW",
  "INVALID_TOKEN",
  "NO_LINK_AVAILABLE",
  "ALREADY_CLAIMED",
  "SAFE_MODE",
  "IP_FLOOD",
  "GEO_BLOCK",
] as const;

export type LogRejectReason = (typeof REJECT_REASONS)[number];

export type LogsQuery = {
  readonly days: 1 | 7 | 30;
  readonly isValid: boolean | null;
  readonly campaignId: string | null;
  readonly stage: LogStage | null;
  readonly country: string | null;
  readonly reason: LogRejectReason | null;
  readonly q: string | null;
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
const isValidSchema = z.enum(["true", "false"]).transform((value) => value === "true");
const stageSchema = z.enum(["REQUEST", "LANDING_VIEW", "REDIRECT"]);
const campaignIdSchema = z.string().min(1).max(64);
const countrySchema = z.string().min(1).max(10);
const reasonSchema = z.enum(REJECT_REASONS);
const qSchema = z.string().regex(/^[A-Za-z0-9]{1,24}$/);
const limitSchema = z.coerce.number().int();
const cursorSchema = z.string().min(1).max(256);

const DEFAULT_DAYS = 7 as const;
const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

export function parseLogsQuery(searchParams: RawParams): LogsQuery {
  const params: RawParams = searchParams ?? {};

  const daysParsed = daysSchema.safeParse(firstValue(params.days));
  const days = daysParsed.success ? daysParsed.data : DEFAULT_DAYS;

  const isValidParsed = isValidSchema.safeParse(firstValue(params.isValid));
  const isValid = isValidParsed.success ? isValidParsed.data : null;

  const campaignIdParsed = campaignIdSchema.safeParse(firstValue(params.campaignId));
  const campaignId = campaignIdParsed.success ? campaignIdParsed.data : null;

  const stageParsed = stageSchema.safeParse(firstValue(params.stage));
  const stage = stageParsed.success ? stageParsed.data : null;

  const countryParsed = countrySchema.safeParse(firstValue(params.country));
  const country = countryParsed.success ? countryParsed.data : null;

  const reasonParsed = reasonSchema.safeParse(firstValue(params.reason));
  const reason = reasonParsed.success ? reasonParsed.data : null;

  const qParsed = qSchema.safeParse(firstValue(params.q));
  const q = qParsed.success ? qParsed.data : null;

  const limitParsed = limitSchema.safeParse(firstValue(params.limit));
  const limitRaw = limitParsed.success ? limitParsed.data : DEFAULT_LIMIT;
  const limit = Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(limitRaw)));

  const cursorParsed = cursorSchema.safeParse(firstValue(params.cursor));
  const cursor = cursorParsed.success ? cursorParsed.data : null;

  return { days, isValid, campaignId, stage, country, reason, q, limit, cursor };
}
