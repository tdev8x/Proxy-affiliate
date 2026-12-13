import type { Prisma } from "@prisma/client";

import { PageHeader } from "@/components/admin/PageHeader";
import { TablePagination } from "@/components/admin/TablePagination";

import { decodeCursor, encodeCursor } from "@/lib/admin/cursor";
import { parseVisitorsQuery } from "@/lib/admin/visitors-query";
import { getPrisma } from "@/lib/db/prisma";

import { VisitorsFilterBar } from "./VisitorsFilterBar";
import { VisitorsTable } from "./VisitorsTable";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * /admin/visitors — read-only browser over VisitorSession.
 *
 * (a) Auth is the (admin) layout's job (verifySessionCookie + cookie gate). This page
 *     deliberately does NOT read the session cookie or re-implement the gate.
 * (b) Explicit `select`, never the full row and never `include`: the object passed to the
 *     client table is serialised into the RSC flight payload, so only the six display fields
 *     are selected. The `clicks` relation is never touched.
 * (c) Mutable-anchor trade-off: the keyset anchor is `lastSeenAt`, which touchVisitorSession
 *     rewrites on every click. A visitor who clicks mid-pagination can therefore move across
 *     the anchor between two page fetches, so a row may be skipped or repeated for one
 *     paging walk. That is acceptable for a live admin browser (it is not an export): rows are
 *     never lost from the table itself, only from a single cursor walk.
 *
 * Pagination is keyset over (lastSeenAt DESC, id DESC): the cursor is an anchor into the
 * [lastSeenAt] index, not an offset. `take: limit + 1` fetches one extra row to answer hasNext.
 */
export default async function VisitorsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = parseVisitorsQuery(params);

  const cursor = query.cursor !== null ? decodeCursor(query.cursor) : null;
  const daysStart = new Date(Date.now() - query.days * DAY_MS);

  // The only secondary index is [lastSeenAt], so the range filter is always present and is
  // the base every query rides on.
  const baseWhere: Prisma.VisitorSessionWhereInput = { lastSeenAt: { gte: daysStart } };

  // Direction. "Next" walks older rows via the lt keyset tuple. "Prev" must walk NEWER rows,
  // so it carries nav=prev and uses the mirrored gt tuple — without that a first-row anchor
  // would shift the window forward by one row instead of going back. nav is read straight
  // from the raw params so it stays out of the VisitorsQuery contract (the parser ignores
  // unknown params).
  const rawNav = params.nav;
  const goPrev = (Array.isArray(rawNav) ? rawNav[0] : rawNav) === "prev";

  let where: Prisma.VisitorSessionWhereInput = baseWhere;
  let orderBy: Prisma.VisitorSessionOrderByWithRelationInput[] = [
    { lastSeenAt: "desc" },
    { id: "desc" },
  ];
  if (cursor !== null) {
    // decodeCursor stores the anchor date under the generic `createdAt` field; here it is the
    // lastSeenAt of the row the walk is anchored on.
    const anchorLastSeenAt = cursor.createdAt;
    if (goPrev) {
      where = {
        ...baseWhere,
        OR: [
          { lastSeenAt: { gt: anchorLastSeenAt } },
          { AND: [{ lastSeenAt: { equals: anchorLastSeenAt } }, { id: { gt: cursor.id } }] },
        ],
      };
      orderBy = [{ lastSeenAt: "asc" }, { id: "asc" }];
    } else {
      // Keyset tuple for the next page: strictly "before" the anchor in (lastSeenAt, id) DESC.
      where = {
        ...baseWhere,
        OR: [
          { lastSeenAt: { lt: anchorLastSeenAt } },
          { AND: [{ lastSeenAt: { equals: anchorLastSeenAt } }, { id: { lt: cursor.id } }] },
        ],
      };
    }
  }

  const prisma = getPrisma();
  const [fetched, total] = await Promise.all([
    prisma.visitorSession.findMany({
      where,
      // Explicit select of the six display fields only. Never `include`, never the clicks
      // relation: everything selected is serialised into the RSC flight payload.
      select: {
        id: true,
        visitorKey: true,
        clickCount: true,
        recentLinkIds: true,
        firstSeenAt: true,
        lastSeenAt: true,
      },
      orderBy,
      take: query.limit + 1,
    }),
    // Total for the range ignoring the cursor: everything the current filters match, not just
    // what remains after the anchor.
    prisma.visitorSession.count({ where: baseWhere }),
  ]);

  const overflow = fetched.length > query.limit;

  let rows: typeof fetched;
  let hasNext: boolean;
  let hasPrev: boolean;
  if (cursor === null) {
    hasNext = overflow;
    hasPrev = false;
    rows = overflow ? fetched.slice(0, query.limit) : fetched;
  } else if (goPrev) {
    // Ascending fetch: the row closest to the anchor comes first. Trim the extra NEWEST row
    // (it proves a page further up exists) then reverse to the DESC display order.
    const trimmed = overflow ? fetched.slice(0, query.limit) : fetched;
    rows = [...trimmed].reverse();
    hasPrev = overflow; // more, newer rows exist above this page
    hasNext = true; // we arrived from a page below, so older rows always exist
  } else {
    hasNext = overflow;
    hasPrev = true; // any page reached by a next cursor has newer rows before it
    rows = overflow ? fetched.slice(0, query.limit) : fetched;
  }

  const first = rows[0];
  const last = rows[rows.length - 1];

  function hrefFor(
    anchor: { readonly lastSeenAt: Date; readonly id: string } | null,
    dir: "next" | "prev",
  ): string {
    const search = new URLSearchParams();
    search.set("days", String(query.days));
    search.set("limit", String(query.limit));
    if (anchor !== null) search.set("cursor", encodeCursor(anchor.lastSeenAt, anchor.id));
    if (dir === "prev") search.set("nav", "prev");
    return `/admin/visitors?${search.toString()}`;
  }

  const prevHref = hrefFor(first ? { lastSeenAt: first.lastSeenAt, id: first.id } : null, "prev");
  const nextHref = hrefFor(last ? { lastSeenAt: last.lastSeenAt, id: last.id } : null, "next");

  return (
    <>
      <PageHeader
        title="Khách truy cập"
        description="Xem lần truy cập gần nhất, số lượt click và liên kết đã nhận theo từng phiên."
      />
      <VisitorsFilterBar current={query} />
      <VisitorsTable rows={rows} />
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
