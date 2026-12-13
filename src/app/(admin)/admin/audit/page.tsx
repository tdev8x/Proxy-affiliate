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

export default async function AuditPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = parseAuditQuery(params);

  const cursor = query.cursor !== null ? decodeCursor(query.cursor) : null;
  const daysStart = new Date(Date.now() - query.days * DAY_MS);

  const baseWhere: Prisma.AdminAuditLogWhereInput = { createdAt: { gte: daysStart } };
  if (query.entityType !== null) baseWhere.entityType = query.entityType;
  if (query.action !== null) baseWhere.action = query.action;
  if (query.entityId !== null) baseWhere.entityId = query.entityId;
  if (query.actor !== null) baseWhere.actorEmail = query.actor;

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
