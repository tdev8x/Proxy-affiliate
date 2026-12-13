import type { Prisma } from "@prisma/client";

import { PageHeader } from "@/components/admin/PageHeader";
import { TablePagination } from "@/components/admin/TablePagination";

import { decodeCursor, encodeCursor } from "@/lib/admin/cursor";
import { parseAuditQuery } from "@/lib/admin/audit-query";
import { getPrisma } from "@/lib/db/prisma";

import { AuditFilterBar } from "./AuditFilterBar";
import { AuditTable } from "./AuditTable";

export const dynamic = "force-dynamic";

const DAY_MS = 24 * 60 * 60 * 1000;

type SearchParams = Record<string, string | string[] | undefined>;

/**
 * /admin/audit — read-only browser over AdminAuditLog.
 *
 * Auth is the (admin) layout's job (verifySessionCookie + cookie gate). This page deliberately
 * does NOT read the session cookie or re-implement the gate. No Server Action, no write path:
 * it is purely a read view and never selects the internal `actorId` or the always-null
 * `ipAddress` / `userAgent`, so nothing internal leaks into the RSC flight payload.
 *
 * Pagination is keyset over (createdAt DESC, id DESC): the cursor is an anchor into the
 * index, not an offset. `take: limit + 1` fetches one extra row purely to answer hasNext.
 */
export default async function AuditPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = parseAuditQuery(params);

  const cursor = query.cursor !== null ? decodeCursor(query.cursor) : null;
  const daysStart = new Date(Date.now() - query.days * DAY_MS);

  // Base filter: only the combinations the AdminAuditLog indexes support.
  // - createdAt >= daysStart always (range on [createdAt]).
  // - entityType / action / entityId / actorEmail are optional; each rides on the range.
  // - entityType + entityId together hit the [entityType, entityId] index.
  const baseWhere: Prisma.AdminAuditLogWhereInput = { createdAt: { gte: daysStart } };
  if (query.entityType !== null) baseWhere.entityType = query.entityType;
  if (query.action !== null) baseWhere.action = query.action;
  if (query.entityId !== null) baseWhere.entityId = query.entityId;
  if (query.actor !== null) baseWhere.actorEmail = query.actor;

  // Direction. Page 2+ is reached with a single opaque cursor. "Next" walks older rows via
  // the lt keyset tuple below. "Prev" must walk NEWER rows, so it carries nav=prev and uses
  // the mirrored gt tuple — without that, a first-row anchor would shift the window forward
  // by one row instead of going back. nav is read straight from the raw params so it stays
  // out of the AuditQuery contract (parseAuditQuery ignores unknown params). dir stays reserved
  // for sorting and is never used.
  const rawNav = params.nav;
  const goPrev = (Array.isArray(rawNav) ? rawNav[0] : rawNav) === "prev";

  let where: Prisma.AdminAuditLogWhereInput = baseWhere;
  let orderBy: Prisma.AdminAuditLogOrderByWithRelationInput[] = [
    { createdAt: "desc" },
    { id: "desc" },
  ];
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
  const [fetched, total] = await Promise.all([
    prisma.adminAuditLog.findMany({
      where,
      // Explicit select, never the full row: this object is passed as props to a client
      // component, so every selected field is serialised into the RSC flight payload in
      // the HTML. `actorId`, `ipAddress` and `userAgent` are deliberately NOT selected:
      // `actorId` is an internal session identifier, and `ipAddress` / `userAgent` are always
      // NULL by design (§2), so selecting them would leak internals into flight data.
      select: {
        id: true,
        actorEmail: true,
        action: true,
        entityType: true,
        entityId: true,
        beforeJson: true,
        afterJson: true,
        createdAt: true,
      },
      orderBy,
      take: query.limit + 1,
    }),
    // Total for the filter ignoring the cursor: everything the current filters match,
    // not just what remains after the anchor.
    prisma.adminAuditLog.count({ where: baseWhere }),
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
    anchor: { readonly createdAt: Date; readonly id: string } | null,
    dir: "next" | "prev",
  ): string {
    const search = new URLSearchParams();
    search.set("days", String(query.days));
    if (query.entityType !== null) search.set("entityType", query.entityType);
    if (query.action !== null) search.set("action", query.action);
    if (query.entityId !== null) search.set("entityId", query.entityId);
    if (query.actor !== null) search.set("actor", query.actor);
    search.set("limit", String(query.limit));
    if (anchor !== null) search.set("cursor", encodeCursor(anchor.createdAt, anchor.id));
    if (dir === "prev") search.set("nav", "prev");
    return `/admin/audit?${search.toString()}`;
  }

  const prevHref = hrefFor(first ? { createdAt: first.createdAt, id: first.id } : null, "prev");
  const nextHref = hrefFor(last ? { createdAt: last.createdAt, id: last.id } : null, "next");

  return (
    <>
      <PageHeader
        title="Lịch sử quản trị"
        description="Tra cứu người thực hiện và nội dung thay đổi trên hệ thống."
      />
      <AuditFilterBar current={query} />
      <AuditTable rows={rows} />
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
