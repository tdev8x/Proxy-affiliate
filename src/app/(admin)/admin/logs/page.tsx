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

export default async function LogsPage({
  searchParams,
}: {
  readonly searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const query = parseLogsQuery(params);

  const cursor = query.cursor !== null ? decodeCursor(query.cursor) : null;
  const daysStart = new Date(Date.now() - query.days * DAY_MS);

  const baseWhere: Prisma.ClickLogWhereInput = { createdAt: { gte: daysStart } };
  if (query.isValid !== null) baseWhere.isValid = query.isValid;
  if (query.campaignId !== null) baseWhere.campaignId = query.campaignId;
  if (query.campaignId !== null && query.stage !== null) baseWhere.stage = query.stage;
  if (query.country !== null) baseWhere.countryCode = query.country;
  if (query.reason !== null) baseWhere.rejectReason = query.reason;
  if (query.q !== null) baseWhere.id = { startsWith: query.q };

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
    prisma.clickLog.count({ where: baseWhere }),
    prisma.campaign.findMany({ select: { id: true, slug: true }, orderBy: { slug: "asc" } }),
  ]);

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
    const trimmed = overflow ? displayFetched.slice(0, query.limit) : displayFetched;
    rows = [...trimmed].reverse();
    hasPrev = overflow;
    hasNext = true;
  } else {
    hasNext = overflow;
    hasPrev = true;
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
