// A8a gate — read-only AdminAuditLog browser at /admin/audit: parser contract, page static
// contract, filter-bar invariant, XSS discipline, keyset pagination semantics, and DB residue.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a8a_audit.ts
//
// Exactly 17 checks (P0–P16); TOTAL=17 FAILURES=0 is the expected result.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Prisma } from "@prisma/client";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import { parseAuditQuery } from "@/lib/admin/audit-query";
import type { AuditQuery } from "@/lib/admin/audit-query";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

type RawParams = Record<string, string | string[] | undefined>;

const PAGE = "src/app/(admin)/admin/audit/page.tsx";
const FILTER_BAR = "src/app/(admin)/admin/audit/AuditFilterBar.tsx";
const TABLE = "src/app/(admin)/admin/audit/AuditTable.tsx";
const DIFF = "src/app/(admin)/admin/audit/JsonDiff.tsx";
const PARSER = "src/lib/admin/audit-query.ts";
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

const ACTOR_EMAIL = "probe-a8a@example.invalid";
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// Module scope so the catch handler can clean up even when a check throws mid-run.
const ownIds: string[] = [];

async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();

  // ------------------------------------------------------------------ static contract (P0–P6)
  const pageSource = stripComments(readSource(PAGE));
  const filterBarSource = stripComments(readSource(FILTER_BAR));
  const tableSource = stripComments(readSource(TABLE));
  const diffSource = stripComments(readSource(DIFF));
  const parserSource = stripComments(readSource(PARSER));
  const sidebarSource = stripComments(readSource(SIDEBAR));

  {
    const hasDynamic = pageSource.includes('export const dynamic = "force-dynamic"');
    const noAuth = !pageSource.includes("cookies(") && !pageSource.includes("verifySessionCookie");
    record(hasDynamic && noAuth, "(P0) page: force-dynamic, no cookie/session auth reads", `dynamic=${hasDynamic} noAuth=${noAuth}`);
  }

  {
    const hasSelect = pageSource.includes("select:");
    const noActorId = !pageSource.includes("actorId: true");
    const noIpAddress = !pageSource.includes("ipAddress: true");
    const noUserAgent = !pageSource.includes("userAgent: true");
    record(
      hasSelect && noActorId && noIpAddress && noUserAgent,
      "(P1) page: explicit select, no actorId/ipAddress/userAgent selected",
      `select=${hasSelect} noActorId=${noActorId} noIpAddress=${noIpAddress} noUserAgent=${noUserAgent}`,
    );
  }

  {
    const importsCursor = pageSource.includes("@/lib/admin/cursor");
    const hasEncode = pageSource.includes("encodeCursor");
    const hasDecode = pageSource.includes("decodeCursor");
    const handlesNav = pageSource.includes("nav");
    const handlesPrev = pageSource.includes("prev");
    record(
      importsCursor && hasEncode && hasDecode && handlesNav && handlesPrev,
      "(P2) page: imports cursor, handles nav + prev",
      `imports=${importsCursor} encode=${hasEncode} decode=${hasDecode} nav=${handlesNav} prev=${handlesPrev}`,
    );
  }

  {
    const pushesAudit = filterBarSource.includes("router.push(`/admin/audit");
    const noCursorSet = !filterBarSource.includes('set("cursor"');
    record(pushesAudit && noCursorSet, "(P3) filter bar: pushes /admin/audit, never sets cursor", `pushes=${pushesAudit} noCursorSet=${noCursorSet}`);
  }

  {
    const noDangerous =
      !pageSource.includes("dangerouslySetInnerHTML") &&
      !tableSource.includes("dangerouslySetInnerHTML") &&
      !diffSource.includes("dangerouslySetInnerHTML") &&
      !filterBarSource.includes("dangerouslySetInnerHTML");
    record(noDangerous, "(P4) no dangerouslySetInnerHTML in page/table/diff/filter-bar", `clean=${noDangerous}`);
  }

  {
    const noServerOnly = !parserSource.includes("server-only");
    const noDb = !parserSource.includes("@/lib/db/");
    const noHeaders = !parserSource.includes("next/headers");
    record(noServerOnly && noDb && noHeaders, "(P5) parser: pure, no server-only/db/headers imports", `serverOnly=${noServerOnly} db=${noDb} headers=${noHeaders}`);
  }

  {
    record(sidebarSource.includes('href: "/admin/audit"'), "(P6) sidebar: /admin/audit route still registered", `present=${sidebarSource.includes('href: "/admin/audit"')}`);
  }

  // ------------------------------------------------------------------ parser contract (P7–P9)
  {
    const q = parseAuditQuery({});
    const ok =
      q.days === 7 &&
      q.limit === 50 &&
      q.entityType === null &&
      q.action === null &&
      q.entityId === null &&
      q.actor === null &&
      q.cursor === null;
    record(ok, "(P7) empty params -> defaults", `days=${q.days} limit=${q.limit} entityType=${q.entityType} action=${q.action} entityId=${q.entityId} actor=${q.actor} cursor=${q.cursor}`);
  }

  {
    let threw = false;
    let q: AuditQuery | null = null;
    try {
      q = parseAuditQuery({
        days: ["7", "1"] as unknown as string | string[] | undefined,
        entityType: "not-a-type",
        action: "campaign.delete",
        entityId: "",
        actor: "not-an-email",
        limit: "not-a-number",
        cursor: "x".repeat(300),
      });
    } catch {
      threw = true;
    }
    const ok =
      !threw &&
      q !== null &&
      q.days === 7 &&
      q.entityType === null &&
      q.action === null &&
      q.entityId === null &&
      q.actor === null &&
      q.limit === 50 &&
      q.cursor === null;
    record(ok, "(P8) garbage + array params never throw, fall back, days first-value", `threw=${threw} days=${q?.days} limit=${q?.limit} cursor=${q?.cursor}`);
  }

  {
    const d14 = parseAuditQuery({ days: "14" });
    const a9 = parseAuditQuery({ action: "campaign.delete" });
    const et9 = parseAuditQuery({ entityType: "ClickLog" });
    const l9999 = parseAuditQuery({ limit: "9999" });
    const l0 = parseAuditQuery({ limit: "0" });
    const c257 = parseAuditQuery({ cursor: "x".repeat(257) });
    const badActor = parseAuditQuery({ actor: "not-an-email" });
    const ok =
      d14.days === 7 &&
      a9.action === null &&
      et9.entityType === null &&
      l9999.limit === 100 &&
      l0.limit === 1 &&
      c257.cursor === null &&
      badActor.actor === null;
    record(
      ok,
      "(P9) whitelist + clamp: days=14->7, bad action/entityType->null, limit 9999->100/0->1, 257cursor->null, bad email->null",
      `days=${d14.days} action=${a9.action} entityType=${et9.entityType} limit9999=${l9999.limit} limit0=${l0.limit} cursor257=${c257.cursor} actor=${badActor.actor}`,
    );
  }

  // ------------------------------------------------------------------ DB-backed (P10–P16)
  // Snapshot everything before inserting a single probe row.
  const baselineAudit = await prisma.adminAuditLog.count();
  const baselineClick = await prisma.clickLog.count();
  const baselineVisitor = await prisma.visitorSession.count();
  const baselineDailyStat = await prisma.dailyStat.count();
  const baselineDbsize = await redis.dbsize();

  const now = Date.now();

  // Main keyset rows: entityType Campaign / entityId probe-a8a-main, descending by createdAt.
  // DESC display order: rowA (now-2h), rowB (now-3h), rowC (now-4h), rowD (now-5h).
  const rowA = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "campaign.create", entityType: "Campaign", entityId: "probe-a8a-main", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 2 * HOUR_MS) },
  });
  const rowB = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "campaign.update", entityType: "Campaign", entityId: "probe-a8a-main", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 3 * HOUR_MS) },
  });
  const rowC = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "campaign.activate", entityType: "Campaign", entityId: "probe-a8a-main", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 4 * HOUR_MS) },
  });
  const rowD = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "campaign.archive", entityType: "Campaign", entityId: "probe-a8a-main", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 5 * HOUR_MS) },
  });
  ownIds.push(rowA.id, rowB.id, rowC.id, rowD.id);

  // Range rows: entityId probe-a8a-range, one recent (within 30d) one old (40d ago).
  const rowRangeRecent = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "link.create", entityType: "Campaign", entityId: "probe-a8a-range", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 1 * HOUR_MS) },
  });
  const rowRangeOld = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "link.create", entityType: "Campaign", entityId: "probe-a8a-range", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 40 * DAY_MS) },
  });
  ownIds.push(rowRangeRecent.id, rowRangeOld.id);

  // Decoy: different entityType, must not match entityType+entityId queries.
  const decoy = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "link.create", entityType: "AffiliateLink", entityId: "probe-a8a-main", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 2 * HOUR_MS) },
  });
  ownIds.push(decoy.id);

  // Null round-trip row.
  const nullRow = await prisma.adminAuditLog.create({
    data: { actorEmail: ACTOR_EMAIL, action: "platform.enable", entityType: "PlatformProfile", entityId: "probe-a8a-null", beforeJson: Prisma.DbNull, afterJson: Prisma.DbNull, createdAt: new Date(now - 2 * HOUR_MS) },
  });
  ownIds.push(nullRow.id);

  const baseKeyset = { entityType: "Campaign", entityId: "probe-a8a-main" };

  function keysetWhere(anchor: { readonly createdAt: Date; readonly id: string }, goPrev: boolean): Prisma.AdminAuditLogWhereInput {
    const base: Prisma.AdminAuditLogWhereInput = { ...baseKeyset };
    if (goPrev) {
      return {
        ...base,
        OR: [
          { createdAt: { gt: anchor.createdAt } },
          { AND: [{ createdAt: { equals: anchor.createdAt } }, { id: { gt: anchor.id } }] },
        ],
      };
    }
    return {
      ...base,
      OR: [
        { createdAt: { lt: anchor.createdAt } },
        { AND: [{ createdAt: { equals: anchor.createdAt } }, { id: { lt: anchor.id } }] },
      ],
    };
  }

  // ------------------------------------------------------------------ P10: range filter
  {
    const daysStart = new Date(now - 30 * DAY_MS);
    const fetched = await prisma.adminAuditLog.findMany({
      where: { entityId: "probe-a8a-range", createdAt: { gte: daysStart } },
      select: { id: true, createdAt: true },
    });
    const ok = fetched.length === 1 && fetched[0]?.id === rowRangeRecent.id;
    record(ok, "(P10) range filter: createdAt >= now-30d returns recent, not 40d-old row", `count=${fetched.length} id=${fetched[0]?.id ?? "none"}`);
  }

  // ------------------------------------------------------------------ P11: entityType + entityId
  {
    const fetched = await prisma.adminAuditLog.findMany({
      where: baseKeyset,
      select: { id: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    });
    const ids = new Set(fetched.map((r) => r.id));
    const ok = fetched.length === 4 && ids.has(rowA.id) && ids.has(rowB.id) && ids.has(rowC.id) && ids.has(rowD.id) && !ids.has(decoy.id);
    record(ok, "(P11) entityType + entityId returns exactly own matching rows, decoy excluded", `count=${fetched.length} decoyPresent=${ids.has(decoy.id)}`);
  }

  // ------------------------------------------------------------------ P12: keyset next (lt tuple + DESC)
  {
    const limit = 1;
    const fetched = await prisma.adminAuditLog.findMany({
      where: keysetWhere(rowB, false),
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: limit + 1,
    });
    const ids = new Set(fetched.map((r) => r.id));
    const allOlder = fetched.every((r) => r.createdAt.getTime() < rowB.createdAt.getTime());
    const ok = fetched.length === 2 && ids.has(rowC.id) && ids.has(rowD.id) && !ids.has(rowA.id) && allOlder;
    record(ok, "(P12) keyset next: lt tuple + DESC returns only strictly-older rows, overflow holds", `count=${fetched.length} limit=${limit} olderThanB=${allOlder}`);
  }

  // ------------------------------------------------------------------ P13: keyset prev (gt tuple + ASC)
  {
    const limit = 1;
    const fetched = await prisma.adminAuditLog.findMany({
      where: keysetWhere(rowB, true),
      select: { id: true, createdAt: true },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: limit + 1,
    });
    const ids = new Set(fetched.map((r) => r.id));
    const allNewer = fetched.every((r) => r.createdAt.getTime() > rowB.createdAt.getTime());
    const ok = fetched.length === 1 && ids.has(rowA.id) && !ids.has(rowC.id) && allNewer;
    record(ok, "(P13) keyset prev: gt tuple + ASC returns only strictly-newer rows", `count=${fetched.length} limit=${limit} newerThanB=${allNewer}`);
  }

  // ------------------------------------------------------------------ P14: null round-trip
  {
    const reRead = await prisma.adminAuditLog.findUnique({ where: { id: nullRow.id }, select: { beforeJson: true } });
    const ok = reRead !== null && reRead.beforeJson === null;
    record(ok, "(P14) null round-trip: DbNull re-reads as JS null", `beforeJson=${JSON.stringify(reRead?.beforeJson)}`);
  }

  // ------------------------------------------------------------------ P15: count on cursor-free baseWhere vs anchored subset
  {
    const totalCount = await prisma.adminAuditLog.count({ where: baseKeyset });
    const anchored = await prisma.adminAuditLog.findMany({
      where: keysetWhere(rowB, false),
      select: { id: true },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 5,
    });
    const ok = totalCount === 4 && anchored.length > 0 && anchored.length < totalCount;
    record(ok, "(P15) count on baseWhere equals full set while anchored findMany is a strict subset", `count=${totalCount} anchored=${anchored.length}`);
  }

  // ------------------------------------------------------------------ P16: residue after cleanup
  let p16Ok = false;
  let p16Measured = "error";
  try {
    await prisma.adminAuditLog.deleteMany({ where: { id: { in: ownIds } } });
    const finalAudit = await prisma.adminAuditLog.count();
    const finalClick = await prisma.clickLog.count();
    const finalVisitor = await prisma.visitorSession.count();
    const finalDailyStat = await prisma.dailyStat.count();
    const finalDbsize = await redis.dbsize();
    p16Ok =
      finalAudit === baselineAudit &&
      finalClick === baselineClick &&
      finalVisitor === baselineVisitor &&
      finalDailyStat === baselineDailyStat &&
      finalDbsize === baselineDbsize;
    p16Measured = `audit=${finalAudit}/${baselineAudit} click=${finalClick}/${baselineClick} visitor=${finalVisitor}/${baselineVisitor} dailyStat=${finalDailyStat}/${baselineDailyStat} dbsize=${finalDbsize}/${baselineDbsize}`;
  } catch (error: unknown) {
    p16Measured = `error: ${errMsg(error)}`;
  }
  record(p16Ok, "(P16) residue: AdminAuditLog back to snapshot, other tables + Redis DBSIZE unchanged", p16Measured);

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
    // inserted (empty list before the first insert => nothing matches, nothing deleted).
    if (ownIds.length > 0) {
      await getPrisma().adminAuditLog.deleteMany({ where: { id: { in: ownIds } } });
    }
    await disconnectPrisma();
    await disconnectRedis();
  } catch {
    // best effort
  }
});
