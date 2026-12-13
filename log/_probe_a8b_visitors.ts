// A8b gate — read-only VisitorSession browser at /admin/visitors: parser contract, page static
// contract, filter-bar invariant, XSS discipline, HashChip discipline, keyset pagination
// semantics over the mutable lastSeenAt anchor, and DB residue.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a8b_visitors.ts
//
// Exactly 16 checks (P0–P15); TOTAL=16 FAILURES=0 is the expected result.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Prisma } from "@prisma/client";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import { parseVisitorsQuery } from "@/lib/admin/visitors-query";
import type { VisitorsQuery } from "@/lib/admin/visitors-query";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const PAGE = "src/app/(admin)/admin/visitors/page.tsx";
const FILTER_BAR = "src/app/(admin)/admin/visitors/VisitorsFilterBar.tsx";
const TABLE = "src/app/(admin)/admin/visitors/VisitorsTable.tsx";
const PARSER = "src/lib/admin/visitors-query.ts";
const SIDEBAR = "src/components/admin/Sidebar.tsx";

let total = 0;
let failures = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Module scope so the catch handler can clean up even when a check throws mid-run.
const ownIds: string[] = [];

/** "a8b" + 61 lowercase hex chars = exactly 64 chars, unique per index. */
function visitorKeyFor(index: number): string {
  return "a8b" + index.toString(16).padStart(61, "0");
}

const TIE_A_ID = "probea8btieaaaaaaaaaaaaaa";
const TIE_B_ID = "probea8btiebbbbbbbbbbbbbb";

async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();

  // ------------------------------------------------------------------ static contract (P0–P7)
  const pageSource = stripComments(readSource(PAGE));
  const filterBarSource = stripComments(readSource(FILTER_BAR));
  const tableSource = stripComments(readSource(TABLE));
  const parserSource = stripComments(readSource(PARSER));
  const sidebarSource = stripComments(readSource(SIDEBAR));

  {
    const hasDynamic = pageSource.includes('export const dynamic = "force-dynamic"');
    const noAuth = !pageSource.includes("cookies(") && !pageSource.includes("verifySessionCookie");
    record(hasDynamic && noAuth, "(P0) page: force-dynamic, no cookie/session auth reads", `dynamic=${hasDynamic} noAuth=${noAuth}`);
  }

  {
    const hasSelect = pageSource.includes("select:");
    const noInclude = !pageSource.includes("include:");
    const noClicks = !/clicks\s*:\s*true/.test(pageSource) && !pageSource.includes(".clicks");
    record(hasSelect && noInclude && noClicks, "(P1) page: explicit select, no include, no clicks relation", `select=${hasSelect} noInclude=${noInclude} noClicks=${noClicks}`);
  }

  {
    const importsCursor = pageSource.includes("@/lib/admin/cursor");
    const hasEncode = pageSource.includes("encodeCursor");
    const hasDecode = pageSource.includes("decodeCursor");
    const handlesNav = pageSource.includes("nav");
    const handlesPrev = pageSource.includes("prev");
    record(importsCursor && hasEncode && hasDecode && handlesNav && handlesPrev, "(P2) page: imports cursor, uses encode/decode, handles nav + prev", `imports=${importsCursor} encode=${hasEncode} decode=${hasDecode} nav=${handlesNav} prev=${handlesPrev}`);
  }

  {
    const pushesVisitors = filterBarSource.includes("router.push(`/admin/visitors");
    const noCursorSet = !filterBarSource.includes('set("cursor"');
    record(pushesVisitors && noCursorSet, "(P3) filter bar: pushes /admin/visitors, never sets cursor", `pushes=${pushesVisitors} noCursorSet=${noCursorSet}`);
  }

  {
    const noDangerous =
      !pageSource.includes("dangerouslySetInnerHTML") &&
      !tableSource.includes("dangerouslySetInnerHTML") &&
      !filterBarSource.includes("dangerouslySetInnerHTML");
    record(noDangerous, "(P4) no dangerouslySetInnerHTML in page/table/filter-bar", `clean=${noDangerous}`);
  }

  {
    const noServerOnly = !parserSource.includes("server-only");
    const noDb = !parserSource.includes("@/lib/db/");
    const noHeaders = !parserSource.includes("next/headers");
    record(noServerOnly && noDb && noHeaders, "(P5) parser: pure, no server-only/db/headers imports", `serverOnly=${noServerOnly} db=${noDb} headers=${noHeaders}`);
  }

  {
    const present = sidebarSource.includes('href: "/admin/visitors"');
    record(present, "(P6) sidebar: /admin/visitors route still registered", `present=${present}`);
  }

  {
    // HashChip is reserved for anonymised hashes. On this page that is visitorKey ONLY:
    // exactly one <HashChip> JSX usage, wrapping row.visitorKey; id and recentLinkIds[0] are
    // real cuids rendered with font-mono instead.
    const hashUsage = (tableSource.match(/<HashChip\b/g) ?? []).length;
    const wrapsVisitorKey = /<HashChip[^>]*value=\{row\.visitorKey\}/.test(tableSource);
    const monoCount = (tableSource.match(/font-mono/g) ?? []).length;
    const usesRecentFirst = tableSource.includes("recentLinkIds[0]");
    const noHashOnCuid = !/<HashChip[^>]*row\.(id|recentLinkIds)/.test(tableSource);
    const ok = hashUsage === 1 && wrapsVisitorKey && monoCount >= 2 && usesRecentFirst && noHashOnCuid;
    record(ok, "(P7) table: one HashChip on row.visitorKey, id + recentLinkIds[0] via font-mono", `hashUsage=${hashUsage} wrapsVisitorKey=${wrapsVisitorKey} mono=${monoCount} recentFirst=${usesRecentFirst} noHashOnCuid=${noHashOnCuid}`);
  }

  // ------------------------------------------------------------------ parser contract (P8–P10)
  {
    const q = parseVisitorsQuery({});
    const ok = q.days === 7 && q.limit === 50 && q.cursor === null;
    record(ok, "(P8) empty params -> defaults", `days=${q.days} limit=${q.limit} cursor=${q.cursor}`);
  }

  {
    let threw = false;
    let q: VisitorsQuery | null = null;
    try {
      q = parseVisitorsQuery({
        days: ["7", "1"] as unknown as string | string[] | undefined,
        limit: "not-a-number",
        cursor: "x".repeat(300),
      });
    } catch {
      threw = true;
    }
    const ok = !threw && q !== null && q.days === 7 && q.limit === 50 && q.cursor === null;
    record(ok, "(P9) garbage + array params never throw, fall back, days first-value wins", `threw=${threw} days=${q?.days} limit=${q?.limit} cursor=${q?.cursor}`);
  }

  {
    const d14 = parseVisitorsQuery({ days: "14" });
    const l9999 = parseVisitorsQuery({ limit: "9999" });
    const l0 = parseVisitorsQuery({ limit: "0" });
    const c257 = parseVisitorsQuery({ cursor: "x".repeat(257) });
    const ok = d14.days === 7 && l9999.limit === 100 && l0.limit === 1 && c257.cursor === null;
    record(ok, "(P10) whitelist + clamp: days=14->7, limit 9999->100/0->1, 257cursor->null", `days=${d14.days} limit9999=${l9999.limit} limit0=${l0.limit} cursor257=${c257.cursor}`);
  }

  // ------------------------------------------------------------------ DB-backed (P11–P15)
  // Snapshot everything before inserting a single probe row.
  const baselineVisitor = await prisma.visitorSession.count();
  const baselineClick = await prisma.clickLog.count();
  const baselineAudit = await prisma.adminAuditLog.count();
  const baselineDailyStat = await prisma.dailyStat.count();
  const baselineDbsize = await redis.dbsize();

  const now = Date.now();

  try {
    // Keyset rows in DESC order: rowA (now-2h) > rowB (now-3h) > rowC (now-4h) > rowD (now-5h).
    const rowA = await prisma.visitorSession.create({
      data: {
        visitorKey: visitorKeyFor(0),
        clickCount: 5,
        recentLinkIds: ["clprobea8blink0000000000", "clprobea8blink1111111111"],
        firstSeenAt: new Date(now - 2 * HOUR_MS),
        lastSeenAt: new Date(now - 2 * HOUR_MS),
      },
    });
    const rowB = await prisma.visitorSession.create({
      data: {
        visitorKey: visitorKeyFor(1),
        clickCount: 3,
        recentLinkIds: [],
        firstSeenAt: new Date(now - 3 * HOUR_MS),
        lastSeenAt: new Date(now - 3 * HOUR_MS),
      },
    });
    const rowC = await prisma.visitorSession.create({
      data: {
        visitorKey: visitorKeyFor(2),
        clickCount: 2,
        recentLinkIds: [],
        firstSeenAt: new Date(now - 4 * HOUR_MS),
        lastSeenAt: new Date(now - 4 * HOUR_MS),
      },
    });
    const rowD = await prisma.visitorSession.create({
      data: {
        visitorKey: visitorKeyFor(3),
        clickCount: 1,
        recentLinkIds: [],
        firstSeenAt: new Date(now - 5 * HOUR_MS),
        lastSeenAt: new Date(now - 5 * HOUR_MS),
      },
    });
    ownIds.push(rowA.id, rowB.id, rowC.id, rowD.id);

    // Out-of-range row: 40d old, must fall outside every days=30 range.
    const rowOld = await prisma.visitorSession.create({
      data: {
        visitorKey: visitorKeyFor(4),
        clickCount: 1,
        recentLinkIds: [],
        firstSeenAt: new Date(now - 40 * DAY_MS),
        lastSeenAt: new Date(now - 40 * DAY_MS),
      },
    });
    ownIds.push(rowOld.id);

    // Tie-break rows: identical lastSeenAt (out of range so they never disturb the range
    // checks) with explicit ids so id DESC puts TIE_B before TIE_A deterministically.
    const tieAt = new Date(now - 45 * DAY_MS);
    const tieA = await prisma.visitorSession.create({
      data: {
        id: TIE_A_ID,
        visitorKey: visitorKeyFor(5),
        clickCount: 0,
        recentLinkIds: [],
        firstSeenAt: tieAt,
        lastSeenAt: tieAt,
      },
    });
    const tieB = await prisma.visitorSession.create({
      data: {
        id: TIE_B_ID,
        visitorKey: visitorKeyFor(6),
        clickCount: 0,
        recentLinkIds: [],
        firstSeenAt: tieAt,
        lastSeenAt: tieAt,
      },
    });
    ownIds.push(tieA.id, tieB.id);

    const daysStart = new Date(now - 30 * DAY_MS);
    const baseWhere: Prisma.VisitorSessionWhereInput = { lastSeenAt: { gte: daysStart } };
    const descOrder: Prisma.VisitorSessionOrderByWithRelationInput[] = [
      { lastSeenAt: "desc" },
      { id: "desc" },
    ];
    const ascOrder: Prisma.VisitorSessionOrderByWithRelationInput[] = [
      { lastSeenAt: "asc" },
      { id: "asc" },
    ];

    function nextWhere(anchor: { readonly lastSeenAt: Date; readonly id: string }): Prisma.VisitorSessionWhereInput {
      return {
        ...baseWhere,
        OR: [
          { lastSeenAt: { lt: anchor.lastSeenAt } },
          { AND: [{ lastSeenAt: { equals: anchor.lastSeenAt } }, { id: { lt: anchor.id } }] },
        ],
      };
    }

    function prevWhere(anchor: { readonly lastSeenAt: Date; readonly id: string }): Prisma.VisitorSessionWhereInput {
      return {
        ...baseWhere,
        OR: [
          { lastSeenAt: { gt: anchor.lastSeenAt } },
          { AND: [{ lastSeenAt: { equals: anchor.lastSeenAt } }, { id: { gt: anchor.id } }] },
        ],
      };
    }

    // ------------------------------------------------------------------ P11: keyset next
    {
      const limit = 2;
      const page1Fetched = await prisma.visitorSession.findMany({
        where: baseWhere,
        orderBy: descOrder,
        take: limit + 1,
        select: { id: true, lastSeenAt: true },
      });
      const page1Overflow = page1Fetched.length > limit;
      const page1Rows = page1Overflow ? page1Fetched.slice(0, limit) : page1Fetched;
      const anchor = page1Rows[page1Rows.length - 1];

      let page2RowsIds: string[] = [];
      let page2Overflow = true;
      if (anchor !== undefined) {
        const page2Fetched = await prisma.visitorSession.findMany({
          where: nextWhere(anchor),
          orderBy: descOrder,
          take: limit + 1,
          select: { id: true },
        });
        page2Overflow = page2Fetched.length > limit;
        page2RowsIds = (page2Overflow ? page2Fetched.slice(0, limit) : page2Fetched).map((r) => r.id);
      }

      const page1Ids = page1Rows.map((r) => r.id);
      const ok =
        page1Ids.length === 2 &&
        page1Ids[0] === rowA.id &&
        page1Ids[1] === rowB.id &&
        anchor?.id === rowB.id &&
        page2RowsIds.length === 2 &&
        page2RowsIds[0] === rowC.id &&
        page2RowsIds[1] === rowD.id &&
        page2Overflow === false;
      record(ok, "(P11) keyset next: page1=[A,B], anchor=B, page2=[C,D], overflow=false", `page1=[${page1Ids.join(",")}] anchor=${anchor?.id ?? "none"} page2=[${page2RowsIds.join(",")}] overflow2=${page2Overflow}`);
    }

    // ------------------------------------------------------------------ P12: keyset prev
    {
      const limit = 2;
      const fetchedAsc = await prisma.visitorSession.findMany({
        where: prevWhere({ lastSeenAt: rowC.lastSeenAt, id: rowC.id }),
        orderBy: ascOrder,
        take: limit + 1,
        select: { id: true, lastSeenAt: true },
      });
      const prevOverflow = fetchedAsc.length > limit;
      const trimmed = prevOverflow ? fetchedAsc.slice(0, limit) : fetchedAsc;
      const displayed = [...trimmed].reverse();
      const fetchedIds = fetchedAsc.map((r) => r.id);
      const displayedIds = displayed.map((r) => r.id);
      const ok =
        fetchedIds.length === 2 &&
        fetchedIds[0] === rowB.id &&
        fetchedIds[1] === rowA.id &&
        displayedIds.length === 2 &&
        displayedIds[0] === rowA.id &&
        displayedIds[1] === rowB.id;
      record(ok, "(P12) keyset prev: asc fetch=[B,A], reversed display is DESC [A,B]", `fetched=[${fetchedIds.join(",")}] displayed=[${displayedIds.join(",")}]`);
    }

    // ------------------------------------------------------------------ P13: days range
    {
      const rangeRows = await prisma.visitorSession.findMany({
        where: { lastSeenAt: { gte: daysStart } },
        select: { id: true },
      });
      const ids = new Set(rangeRows.map((r) => r.id));
      const rangeCount = await prisma.visitorSession.count({ where: { lastSeenAt: { gte: daysStart } } });
      // Seeded in-range rows are exactly A,B,C,D; rowOld and the tie rows sit at 40d/45d.
      const seededInRange = 4;
      const oldExcluded = !ids.has(rowOld.id) && !ids.has(tieA.id) && !ids.has(tieB.id);
      const ok =
        oldExcluded &&
        ids.has(rowA.id) &&
        ids.has(rowB.id) &&
        ids.has(rowC.id) &&
        ids.has(rowD.id) &&
        rangeCount === seededInRange + baselineVisitor;
      record(ok, "(P13) days range: gte now-30d excludes 40d row, count = in-range row count", `count=${rangeCount} expected=${seededInRange + baselineVisitor} oldExcluded=${oldExcluded}`);
    }

    // ------------------------------------------------------------------ P14: tie-break
    {
      const both = await prisma.visitorSession.findMany({
        where: { id: { in: [TIE_A_ID, TIE_B_ID] } },
        orderBy: descOrder,
        select: { id: true },
      });
      const firstIsB = both[0]?.id === TIE_B_ID;

      const afterB = await prisma.visitorSession.findMany({
        where: {
          id: { in: [TIE_A_ID, TIE_B_ID] },
          OR: [
            { lastSeenAt: { lt: tieB.lastSeenAt } },
            { AND: [{ lastSeenAt: { equals: tieB.lastSeenAt } }, { id: { lt: tieB.id } }] },
          ],
        },
        orderBy: descOrder,
        select: { id: true },
      });
      const returnsA = afterB.length === 1 && afterB[0]?.id === TIE_A_ID;
      record(firstIsB && returnsA, "(P14) tie-break: id DESC puts …b first, lt tuple anchored at …b returns …a", `first=${both[0]?.id ?? "none"} afterB=[${afterB.map((r) => r.id).join(",")}]`);
    }
  } finally {
    // ------------------------------------------------------------------ P15: residue
    // Recorded even if a prior check threw: this runs in the finally, then the throw (if any)
    // propagates to the catch handler.
    let p15Ok = false;
    let p15Measured = "error";
    try {
      await prisma.visitorSession.deleteMany({ where: { id: { in: ownIds } } });
      // Safety net: remove anything this probe's visitorKey prefix could have left behind.
      await prisma.visitorSession.deleteMany({ where: { visitorKey: { startsWith: "a8b" } } });
      const finalVisitor = await prisma.visitorSession.count();
      const finalClick = await prisma.clickLog.count();
      const finalAudit = await prisma.adminAuditLog.count();
      const finalDailyStat = await prisma.dailyStat.count();
      const finalDbsize = await redis.dbsize();
      p15Ok =
        finalVisitor === baselineVisitor &&
        finalClick === baselineClick &&
        finalAudit === baselineAudit &&
        finalDailyStat === baselineDailyStat &&
        finalDbsize === baselineDbsize;
      p15Measured = `visitor=${finalVisitor}/${baselineVisitor} click=${finalClick}/${baselineClick} audit=${finalAudit}/${baselineAudit} dailyStat=${finalDailyStat}/${baselineDailyStat} dbsize=${finalDbsize}/${baselineDbsize}`;
    } catch (error: unknown) {
      p15Measured = `error: ${errMsg(error)}`;
    }
    record(p15Ok, "(P15) residue: VisitorSession/ClickLog/AdminAuditLog/DailyStat + Redis DBSIZE back to baseline", p15Measured);
  }

  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
  await disconnectPrisma();
  await disconnectRedis();
}

main().catch(async (error: unknown) => {
  total += 1;
  failures += 1;
  console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
  try {
    // Best-effort residue cleanup on any failure path: delete ONLY the ids this probe
    // inserted plus a visitorKey-prefix safety net.
    if (ownIds.length > 0) {
      await getPrisma().visitorSession.deleteMany({ where: { id: { in: ownIds } } });
    }
    await getPrisma().visitorSession.deleteMany({ where: { visitorKey: { startsWith: "a8b" } } });
    await disconnectPrisma();
    await disconnectRedis();
  } catch {
    // best effort
  }
});
