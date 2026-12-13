import type { Prisma } from "@prisma/client";

import { FilterBar } from "@/components/admin/FilterBar";
import { PageHeader } from "@/components/admin/PageHeader";
import { TablePagination } from "@/components/admin/TablePagination";

import { decodeCursor, encodeCursor } from "@/lib/admin/cursor";
import { parseLogsQuery } from "@/lib/admin/query-schema";
import { getPrisma } from "@/lib/db/prisma";

import { LogsTable } from "./LogsTable";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * /admin/logs — the ClickLog browser.
 *
 * Auth is the (admin) layout's job (verifySessionCookie + cookie gate). This page deliberately
 * does NOT read the session cookie or re-implement the gate.
 *
 * Pagination is keyset over (createdAt DESC, id DESC): the cursor is an anchor into the
 * index, not an offset. `take: limit + 1` fetches one extra row purely to answer hasNext.
 */
export default async function LogsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = parseLogsQuery(params);

  const cursor = query.cursor !== null ? decodeCursor(query.cursor) : null;
  const daysStart = new Date(Date.now() - query.days * DAY_MS);

  // Base filter: only the combinations the ClickLog index table supports.
  // - createdAt >= daysStart always (range on [createdAt]).
  // - isValid / campaignId / country / reason / q are optional; each rides on the range.
  // - stage is applied ONLY together with campaignId: the covering index is
  //   [campaignId, stage, createdAt], and a lone stage filter has no supporting index.
  const baseWhere: Prisma.ClickLogWhereInput = { createdAt: { gte: daysStart } };
  if (query.isValid !== null) baseWhere.isValid = query.isValid;
  if (query.campaignId !== null) baseWhere.campaignId = query.campaignId;
  if (query.campaignId !== null && query.stage !== null) baseWhere.stage = query.stage;
  if (query.country !== null) baseWhere.countryCode = query.country;
  if (query.reason !== null) baseWhere.rejectReason = query.reason;
  if (query.q !== null) baseWhere.id = { startsWith: query.q };

  // Direction. Page 2+ is reached with a single opaque cursor. "Next" walks older rows via
  // the lt keyset tuple below. "Prev" must walk NEWER rows, so it carries nav=prev and uses
  // the mirrored gt tuple — without that, a first-row anchor would shift the window forward
  // by one row instead of going back. nav is read straight from the raw params so it stays
  // out of the LogsQuery contract (parseLogsQuery ignores unknown params). dir stays reserved
  // for the documented sort contract (§4.1: &sort=createdAt|clicks&dir=asc|desc) and is never
  // used for pagination.
  const rawNav = params.nav;
  const goPrev = (Array.isArray(rawNav) ? rawNav[0] : rawNav) === "prev";

  let where: Prisma.ClickLogWhereInput = baseWhere;
  let orderBy: Prisma.ClickLogOrderByWithRelationInput[] = [{ createdAt: "desc" }, { id: "desc" }];
  if (cursor !== null) {
    if (goPrev) {
      where = {
        ...baseWhere,
        OR: [
          { createdAt: { gt: cursor.createdAt } },
          { AND: [{ createdAt: { equals: cursor.createdAt } }, { id: { gt: cursor.id } }] },
        ],
      };
      orderBy = [{ createdAt: "asc" }, { id: "asc" }];
    } else {
      // Keyset tuple for the next page: strictly "before" the anchor in (createdAt, id) DESC.
      where = {
        ...baseWhere,
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { AND: [{ createdAt: { equals: cursor.createdAt } }, { id: { lt: cursor.id } }] },
        ],
      };
    }
  }

  const prisma = getPrisma();
  const [fetched, total, campaigns] = await Promise.all([
    prisma.clickLog.findMany({
      where,
      // Explicit select, never the full row: this object is passed as props to a client
      // component, so every selected field is serialised into the RSC flight payload in
      // the HTML. Selecting the whole row leaked both full 64-char hashes into view-source
      // while the UI showed only 8 characters (Q9).
      select: {
        id: true,
        linkId: true,
        visitorSessionId: true,
        stage: true,
        isValid: true,
        rejectReason: true,
        ipHash: true,
        countryCode: true,
        createdAt: true,
        campaign: { select: { slug: true } },
      },
      orderBy,
      take: query.limit + 1,
    }),
    // Total for the filter ignoring the cursor: everything the current filters match,
    // not just what remains after the anchor.
    prisma.clickLog.count({ where: baseWhere }),
    prisma.campaign.findMany({ select: { id: true, slug: true }, orderBy: { slug: "asc" } }),
  ]);

  // Hash values are selected for the server-side display projection, then reduced before
  // crossing the RSC boundary. The client only ever receives the Q9-visible prefix.
  const displayFetched = fetched.map((row) => ({ ...row, ipHash: row.ipHash.slice(0, 8) }));
  const overflow = displayFetched.length > query.limit;

  let rows: typeof displayFetched;
  let hasNext: boolean;
  let hasPrev: boolean;
  if (cursor === null) {
    hasNext = overflow;
    hasPrev = false;
    rows = overflow ? displayFetched.slice(0, query.limit) : displayFetched;
  } else if (goPrev) {
    // Ascending fetch: the row closest to the anchor comes first. Trim the extra NEWEST row
    // (it proves a page further up exists) then reverse to the DESC display order.
    const trimmed = overflow ? displayFetched.slice(0, query.limit) : displayFetched;
    rows = [...trimmed].reverse();
    hasPrev = overflow; // more, newer rows exist above this page
    hasNext = true; // we arrived from a page below, so older rows always exist
  } else {
    hasNext = overflow;
    hasPrev = true; // any page reached by a next cursor has newer rows before it
    rows = overflow ? displayFetched.slice(0, query.limit) : displayFetched;
  }

  const first = rows[0];
  const last = rows[rows.length - 1];

  function hrefFor(
    anchor: { readonly createdAt: Date; readonly id: string } | null,
    dir: "next" | "prev",
  ): string {
    const search = new URLSearchParams();
    search.set("days", String(query.days));
    if (query.isValid !== null) search.set("isValid", String(query.isValid));
    if (query.campaignId !== null) search.set("campaignId", query.campaignId);
    if (query.stage !== null) search.set("stage", query.stage);
    if (query.country !== null) search.set("country", query.country);
    if (query.reason !== null) search.set("reason", query.reason);
    if (query.q !== null) search.set("q", query.q);
    search.set("limit", String(query.limit));
    if (anchor !== null) search.set("cursor", encodeCursor(anchor.createdAt, anchor.id));
    if (dir === "prev") search.set("nav", "prev");
    return `/admin/logs?${search.toString()}`;
  }

  const prevHref = hrefFor(first ? { createdAt: first.createdAt, id: first.id } : null, "prev");
  const nextHref = hrefFor(last ? { createdAt: last.createdAt, id: last.id } : null, "next");

  return (
    <>
      <PageHeader
        title="Nhật ký click"
        description="Tra cứu sự kiện chuyển hướng và nguyên nhân từ chối theo chiến dịch."
      />
      <FilterBar campaigns={campaigns} current={query} />
      <LogsTable rows={rows} />
      <TablePagination
        hasPrev={hasPrev}
        hasNext={hasNext}
        prevHref={prevHref}
        nextHref={nextHref}
        shown={rows.length}
        total={total}
      />
    </>
  );
}
