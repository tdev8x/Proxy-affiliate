import { z } from "zod";

/**
 * Pure parser for the /admin/visitors query string.
 *
 * One zod schema per field, each parsed with safeParse and a hard-coded fallback: bad input
 * never throws to the UI, it just falls back to a default. This module is imported by the
 * RSC page (server) and by the static probe (plain node via tsx), so it must stay free of
 * server-only / DB / next-headers imports.
 *
 * Filter rationale: the ONLY secondary index on VisitorSession is [lastSeenAt], so the
 * always-present `days` range is what every query rides on. A visitorKey prefix search
 * cannot reliably use the unique btree index (a LIKE 'prefix%' over an opaque HMAC digest is
 * not a range seek the planner will trust) and the admin only ever sees an 8-char prefix
 * anyway, so no key/minClicks filter is offered here.
 */

export type VisitorsQuery = {
  readonly days: 1 | 7 | 30;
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
const limitSchema = z.coerce.number().int();
const cursorSchema = z.string().min(1).max(256);

const DEFAULT_DAYS = 7 as const;
const DEFAULT_LIMIT = 50;
const MIN_LIMIT = 1;
const MAX_LIMIT = 100;

export function parseVisitorsQuery(searchParams: RawParams): VisitorsQuery {
  const params: RawParams = searchParams ?? {};

  const daysParsed = daysSchema.safeParse(firstValue(params.days));
  const days = daysParsed.success ? daysParsed.data : DEFAULT_DAYS;

  const limitParsed = limitSchema.safeParse(firstValue(params.limit));
  const limitRaw = limitParsed.success ? limitParsed.data : DEFAULT_LIMIT;
  const limit = Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, Math.floor(limitRaw)));

  const cursorParsed = cursorSchema.safeParse(firstValue(params.cursor));
  const cursor = cursorParsed.success ? cursorParsed.data : null;

  return { days, limit, cursor };
}
