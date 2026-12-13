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

export default async function VisitorsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = parseVisitorsQuery(params);

  const cursor = query.cursor !== null ? decodeCursor(query.cursor) : null;
  const daysStart = new Date(Date.now() - query.days * DAY_MS);

  const baseWhere: Prisma.VisitorSessionWhereInput = { lastSeenAt: { gte: daysStart } };

  const rawNav = params.nav;
  const goPrev = (Array.isArray(rawNav) ? rawNav[0] : rawNav) === "prev";

  let where: Prisma.VisitorSessionWhereInput = baseWhere;
  let orderBy: Prisma.VisitorSessionOrderByWithRelationInput[] = [
    { lastSeenAt: "desc" },
    { id: "desc" },
  ];
  if (cursor !== null) {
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
    const trimmed = overflow ? fetched.slice(0, query.limit) : fetched;
    rows = [...trimmed].reverse();
    hasPrev = overflow;
    hasNext = true;
  } else {
    hasNext = overflow;
    hasPrev = true;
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
