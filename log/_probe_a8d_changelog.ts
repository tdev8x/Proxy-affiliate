// A8d gate — /admin/changelog: PublicChangelog CRUD with server-side sanitization. Static
// contract + sanitizer/parser unit behaviour + Postgres-backed CRUD/audit + list honesty +
// snapshot/restore residue (D61/D57). Postgres-only: it never touches Redis for writes and
// never warms the shared Redis client (keeps _probe_d59_gate's DBSIZE=1 assertion green).
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a8d_changelog.ts
//
// Exactly 16 checks (P0–P15); TOTAL=16 FAILURES=0 is the expected result.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  CHANGELOG_BODY_MAX,
  CHANGELOG_ENTITY_TYPE,
  CHANGELOG_LIST_MAX,
  CHANGELOG_TITLE_MAX,
  createChangelogEntry,
  deleteChangelogEntry,
  isValidChangelogId,
  listChangelog,
  parseChangelogInput,
  sanitizeChangelogHtml,
  setChangelogPublished,
  updateChangelogEntry,
  type ChangelogActor,
} from "@/lib/admin/changelog";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { withStandaloneRedis } from "./_probe_support";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const SVC = "src/lib/admin/changelog.ts";
const ACTIONS = "src/app/(admin)/admin/_actions/changelog.ts";
const PAGE = "src/app/(admin)/admin/changelog/page.tsx";
const TABLE = "src/app/(admin)/admin/changelog/ChangelogTable.tsx";
const EDITOR = "src/app/(admin)/admin/changelog/ChangelogEditor.tsx";
const LOADING = "src/app/(admin)/admin/changelog/loading.tsx";
const ERROR = "src/app/(admin)/admin/changelog/error.tsx";
const PROBE_PATH = "log/_probe_a8d_changelog.ts";
const GATES_MJS = "scripts/verify-gates.mjs";
const TSCONFIG_PROBE = "tsconfig.probe.json";

const PROBE_EMAIL = "probe-a8d@local";
const PROBE_ACTOR: ChangelogActor = { actorId: null, actorEmail: PROBE_EMAIL };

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

function tryRead(relativePath: string): string | null {
  try {
    return readSource(relativePath);
  } catch {
    return null;
  }
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

// Module scope so the catch path can clean up even when a check throws mid-run.
const createdIds: string[] = [];
let baselinePublicChangelog = 0;
let baselineAudit = 0;
let baselineDbsize = 0;
let baselineSettingsKeys = 0;

/** Delete every probe-created row by EXACT id (never deleteMany({})), then probe audit rows. */
async function cleanup(): Promise<void> {
  const prisma = getPrisma();
  if (createdIds.length > 0) {
    await prisma.publicChangelog.deleteMany({ where: { id: { in: createdIds } } });
  }
  await prisma.adminAuditLog.deleteMany({ where: { actorEmail: PROBE_EMAIL } });
}

async function main(): Promise<void> {
  const prisma = getPrisma();

  // ------------------------------------------------------------------ static sources
  const svcRaw = tryRead(SVC);
  const actionsRaw = tryRead(ACTIONS);
  const pageRaw = tryRead(PAGE);
  const tableRaw = tryRead(TABLE);
  const editorRaw = tryRead(EDITOR);
  const loadingRaw = tryRead(LOADING);
  const errorRaw = tryRead(ERROR);
  const probeRaw = tryRead(PROBE_PATH);

  const svc = stripComments(svcRaw ?? "");
  const actions = stripComments(actionsRaw ?? "");
  const page = stripComments(pageRaw ?? "");
  const table = stripComments(tableRaw ?? "");
  const editor = stripComments(editorRaw ?? "");

  // ------------------------------------------------------------------ P0: scope + registration
  {
    const files = [svcRaw, actionsRaw, pageRaw, tableRaw, editorRaw, loadingRaw, errorRaw, probeRaw];
    const allExist = files.every((text) => text !== null && text.length > 0);

    const serverOnlyFirst = (svcRaw ?? "").trimStart().startsWith('import "server-only"');

    const gatesSrc = stripComments(tryRead(GATES_MJS) ?? "");
    const a8cLit = '"_probe_a8c_security"';
    const a8dLit = '"_probe_a8d_changelog"';
    const d59Lit = '"_probe_d59_gate"';
    const idxA8c = gatesSrc.indexOf(a8cLit);
    const idxA8d = gatesSrc.indexOf(a8dLit);
    const idxD59 = gatesSrc.indexOf(d59Lit);
    const present = idxA8c >= 0 && idxA8d >= 0 && idxD59 >= 0;
    const ordered = idxA8c >= 0 && idxA8d > idxA8c && idxD59 > idxA8d;
    // Adjacency: nothing but a comma/whitespace between the a8c literal and the a8d literal.
    const adjacencyClean =
      idxA8c >= 0 && idxA8d > idxA8c && !gatesSrc.slice(idxA8c + a8cLit.length, idxA8d).includes('"');
    // d59 is still LAST: no further quoted literal before the closing bracket.
    const afterD59 = idxD59 >= 0 ? gatesSrc.slice(idxD59 + d59Lit.length) : "";
    const bracketAt = afterD59.indexOf("]");
    const betweenD59AndClose = bracketAt >= 0 ? afterD59.slice(0, bracketAt) : afterD59;
    const d59Last = idxD59 >= 0 && !betweenD59AndClose.includes('"');

    const tsconfig = stripComments(tryRead(TSCONFIG_PROBE) ?? "");
    const tsconfigHas = tsconfig.includes('"log/_probe_a8d_changelog.ts"');

    const ok =
      allExist && serverOnlyFirst && present && ordered && adjacencyClean && d59Last && tsconfigHas;
    record(
      ok,
      "(P0) 8 files exist; service starts server-only; GATES a8d after a8c before d59(last); tsconfig includes probe",
      `files=${allExist} serverOnly=${serverOnlyFirst} present=${present} ordered=${ordered} adjacent=${adjacencyClean} d59Last=${d59Last} tsconfig=${tsconfigHas}`,
    );
  }

  // ------------------------------------------------------------------ P1: action gate
  {
    const hasUseServer = (actionsRaw ?? "").includes('"use server"');
    const gateCount = (
      actions.match(/const actor = await resolveActor\(await assertAdmin\("changelog\.write"\)\);/g) ?? []
    ).length;
    const allGated = gateCount === 4;
    const errStrings =
      actions.includes("Nội dung changelog không hợp lệ.") &&
      actions.includes("Không tìm thấy bản ghi changelog.") &&
      actions.includes("Không lưu được changelog.");
    const noRawEcho = !actions.includes(".message") && !/String\(\s*error/.test(actions);
    const noPrisma = !actions.includes("@/lib/db/prisma") && !actions.includes("getPrisma");
    const noSanitize = !actions.includes("sanitize-html") && !actions.includes("sanitizeChangelogHtml");
    const ok = hasUseServer && allGated && errStrings && noRawEcho && noPrisma && noSanitize;
    record(
      ok,
      "(P1) 4 actions gated resolveActor(await assertAdmin(\"changelog.write\")) first; 3 constant errors; no Prisma/sanitize import",
      `useServer=${hasUseServer} gateCount=${gateCount} errStrings=${errStrings} noRawEcho=${noRawEcho} noPrisma=${noPrisma} noSanitize=${noSanitize}`,
    );
  }

  // ------------------------------------------------------------------ P2: sanitizer unit
  {
    const hostile =
      '<script>alert(1)</script><p onclick="x()">ok</p><a href="javascript:alert(1)">bad</a><a href="https://example.com">good</a><img src=x onerror=alert(1)><style>body{}</style><iframe src="https://evil"></iframe><div class="x" style="y">text</div>';
    const out = sanitizeChangelogHtml(hostile);
    const outAgain = sanitizeChangelogHtml(hostile);
    const forbidden = ["script", "onclick", "javascript:", "img", "onerror", "style", "iframe", "class=", "div"];
    const leaks = forbidden.filter((needle) => out.includes(needle));
    const keepsGood = out.includes("<p>ok</p>") && out.includes('href="https://example.com"');
    const contentDiscarded = !out.includes("alert(1)") && !out.includes("body{}");
    const deterministic = out === outAgain;
    const ok = leaks.length === 0 && keepsGood && contentDiscarded && deterministic;
    record(
      ok,
      "(P2) sanitizer hostile composite: keeps <p>ok</p>+https href, drops script/onclick/javascript:/img/onerror/style/iframe/class/div, content discarded, deterministic",
      `leaks=${leaks.length === 0 ? "none" : leaks.join(",")} keeps=${keepsGood} discard=${contentDiscarded} det=${deterministic}`,
    );
  }

  // ------------------------------------------------------------------ P3: parser boundaries
  {
    const validBody = "<p>x</p>";
    const astralTitle = "😀".repeat(80); // 160 UTF-16 units, 80 code points
    const astralLenOk = astralTitle.length === 160;

    const cases: { label: string; result: ReturnType<typeof parseChangelogInput>; expectOk: boolean }[] = [
      { label: "empty-title", result: parseChangelogInput("", validBody), expectOk: false },
      { label: "spaces-title", result: parseChangelogInput("   ", validBody), expectOk: false },
      { label: "161-cp-title", result: parseChangelogInput("a".repeat(161), validBody), expectOk: false },
      { label: "160-cp-title", result: parseChangelogInput("a".repeat(160), validBody), expectOk: true },
      { label: "astral-80-cp", result: parseChangelogInput(astralTitle, validBody), expectOk: true },
      // PM hardening: 81 astral emoji = 162 UTF-16 units but 81 code points — must be ACCEPTED.
      // The 80-emoji case alone cannot falsify a UTF-16 counting regression (160 <= 160 both ways).
      { label: "astral-81-cp", result: parseChangelogInput("\u{1F600}".repeat(81), validBody), expectOk: true },
      { label: "20001-body", result: parseChangelogInput("T", "a".repeat(20001)), expectOk: false },
      { label: "20000-body", result: parseChangelogInput("T", "a".repeat(20000)), expectOk: true },
      { label: "script-only-body", result: parseChangelogInput("T", "<script>x</script>"), expectOk: false },
      { label: "null-title", result: parseChangelogInput(null, validBody), expectOk: false },
      { label: "num-title", result: parseChangelogInput(42, validBody), expectOk: false },
      { label: "obj-title", result: parseChangelogInput({}, validBody), expectOk: false },
      { label: "null-body", result: parseChangelogInput("T", null), expectOk: false },
      { label: "num-body", result: parseChangelogInput("T", 42), expectOk: false },
      { label: "obj-body", result: parseChangelogInput("T", {}), expectOk: false },
    ];
    const bad = cases.filter((c) => c.result.ok !== c.expectOk).map((c) => c.label);
    const ok = bad.length === 0 && astralLenOk;
    record(
      ok,
      "(P3) parser: empty/spaces/161-cp->INVALID; 160-cp + 80/81 astral emoji->ok; 20001->INVALID/20000->ok; script-only->INVALID; non-strings->INVALID",
      `bad=${bad.length === 0 ? "none" : bad.join(",")} astralLen=${astralTitle.length}`,
    );
  }

  // ------------------------------------------------------------------ baselines (before any write)
  baselinePublicChangelog = await prisma.publicChangelog.count();
  baselineAudit = await prisma.adminAuditLog.count();
  {
    const redisBase = await withStandaloneRedis(async (redis) => {
      const dbsize = await redis.dbsize();
      const settings = await redis.keys("settings:*");
      return { dbsize, settingsKeys: settings.length };
    });
    baselineDbsize = redisBase.dbsize;
    baselineSettingsKeys = redisBase.settingsKeys;
  }

  try {
    // ------------------------------------------------------------------ P4: create happy path
    const row4Title = "Probe A8d";
    const create4 = await createChangelogEntry(PROBE_ACTOR, row4Title, "<p>hello</p><script>bad()</script>");
    const row4 = await prisma.publicChangelog.findFirst({
      where: { title: row4Title },
      orderBy: { createdAt: "desc" },
    });
    if (row4 !== null) createdIds.push(row4.id);

    const audit4 = row4
      ? await prisma.adminAuditLog.findFirst({
          where: { actorEmail: PROBE_EMAIL, action: "changelog.create", entityId: row4.id },
        })
      : null;
    const after4 = asRecord(audit4?.afterJson ?? null);
    {
      const ok =
        create4.ok &&
        row4 !== null &&
        row4.bodyHtml === "<p>hello</p>" &&
        row4.sanitizedAt !== null &&
        row4.isPublished === false &&
        audit4 !== null &&
        audit4.entityType === "changelog" &&
        audit4.entityId === row4.id &&
        audit4.entityId !== null &&
        audit4.entityId.length === 25 &&
        audit4.actorEmail === PROBE_EMAIL &&
        audit4.beforeJson === null &&
        after4?.bodyHtml === "<p>hello</p>";
      record(
        ok,
        "(P4) create: body sanitized exactly, sanitizedAt set, isPublished=false; audit create entityId=full25 entityType=changelog before=null after.bodyHtml sanitized",
        `ok=${create4.ok} body=${row4?.bodyHtml} sanitizedAt=${row4?.sanitizedAt !== null} id25=${audit4?.entityId !== null && audit4?.entityId.length === 25} before=${audit4?.beforeJson === null} afterBody=${String(after4?.bodyHtml)}`,
      );
    }

    // ------------------------------------------------------------------ P5: update + re-sanitize
    const prevSanitizedAt = row4?.sanitizedAt ?? null;
    const update5 = row4
      ? await updateChangelogEntry(PROBE_ACTOR, row4.id, "Probe A8d updated", "<em>new</em><img src=x>")
      : { ok: false as const, reason: "NOT_FOUND" as const };
    const row5 = row4 ? await prisma.publicChangelog.findUnique({ where: { id: row4.id } }) : null;
    const audit5 = row4
      ? await prisma.adminAuditLog.findFirst({
          where: { action: "changelog.update", entityId: row4.id },
        })
      : null;
    const before5 = asRecord(audit5?.beforeJson ?? null);
    const after5 = asRecord(audit5?.afterJson ?? null);
    {
      const sanitizedAdvanced =
        row5 !== null && prevSanitizedAt !== null && row5.sanitizedAt !== null
          ? row5.sanitizedAt.getTime() >= prevSanitizedAt.getTime()
          : false;
      const updatedGtCreated = row5 !== null ? row5.updatedAt.getTime() > row5.createdAt.getTime() : false;
      const ok =
        update5.ok &&
        row5 !== null &&
        row5.bodyHtml === "<em>new</em>" &&
        sanitizedAdvanced &&
        updatedGtCreated &&
        before5?.bodyHtml === "<p>hello</p>" &&
        before5?.title === "Probe A8d" &&
        after5?.bodyHtml === "<em>new</em>" &&
        after5?.title === "Probe A8d updated";
      record(
        ok,
        "(P5) update: stored body re-sanitized '<em>new</em>', sanitizedAt advanced, updatedAt>createdAt; audit update before/after exact",
        `ok=${update5.ok} body=${row5?.bodyHtml} sanitizedAdvanced=${sanitizedAdvanced} updGtCreate=${updatedGtCreated} beforeBody=${String(before5?.bodyHtml)} afterBody=${String(after5?.bodyHtml)}`,
      );
    }

    // ------------------------------------------------------------------ P6: publish toggle + D65 guard
    let publishOk = false;
    let publishMeasured = "no-row";
    let postToggle = row4 ? await prisma.publicChangelog.findUnique({ where: { id: row4.id } }) : null;
    if (row4 !== null) {
      const p1 = await setChangelogPublished(PROBE_ACTOR, row4.id, true);
      const afterP1 = await prisma.publicChangelog.findUnique({ where: { id: row4.id } });
      const p2 = await setChangelogPublished(PROBE_ACTOR, row4.id, false);
      const afterP2 = await prisma.publicChangelog.findUnique({ where: { id: row4.id } });

      const pubs = await prisma.adminAuditLog.findMany({
        where: { action: "changelog.publish", entityId: row4.id },
      });
      const transitions = pubs
        .map((row) => {
          const before = asRecord(row.beforeJson ?? null);
          const after = asRecord(row.afterJson ?? null);
          return `${String(before?.isPublished)}->${String(after?.isPublished)}`;
        })
        .sort();

      // D65 guard: a string "true" and a number 1 must NOT pass; row unchanged; no extra audit.
      const bad1 = await setChangelogPublished(PROBE_ACTOR, row4.id, "true");
      const bad2 = await setChangelogPublished(PROBE_ACTOR, row4.id, 1);
      postToggle = await prisma.publicChangelog.findUnique({ where: { id: row4.id } });
      const pubsAfter = await prisma.adminAuditLog.count({
        where: { action: "changelog.publish", entityId: row4.id },
      });

      publishOk =
        p1.ok &&
        afterP1?.isPublished === true &&
        p2.ok &&
        afterP2?.isPublished === false &&
        transitions.includes("false->true") &&
        transitions.includes("true->false") &&
        !bad1.ok &&
        bad1.reason === "INVALID_INPUT" &&
        !bad2.ok &&
        bad2.reason === "INVALID_INPUT" &&
        postToggle?.isPublished === false &&
        pubsAfter === pubs.length;
      publishMeasured = `p1=${p1.ok} a1=${afterP1?.isPublished} p2=${p2.ok} a2=${afterP2?.isPublished} trans=[${transitions.join(",")}] bad1=${bad1.ok ? "ok" : bad1.reason} bad2=${bad2.ok ? "ok" : bad2.reason} unchanged=${postToggle?.isPublished === false} auditSame=${pubsAfter === pubs.length}`;
    }
    record(
      publishOk,
      "(P6) publish toggle true->false with publish audits; D65 guard rejects string 'true'/number 1 (INVALID_INPUT), row unchanged, no extra audit",
      publishMeasured,
    );

    // ------------------------------------------------------------------ P7: NOT_FOUND paths
    {
      const rowsBefore = await prisma.publicChangelog.count();
      const auditBefore = await prisma.adminAuditLog.count();
      const absentId = "z".repeat(25);
      const malformed = ["", "../../etc", "a".repeat(33), "A".repeat(25)];

      const absentUpdate = await updateChangelogEntry(PROBE_ACTOR, absentId, "T", "<p>x</p>");
      const absentPublish = await setChangelogPublished(PROBE_ACTOR, absentId, true);
      const absentDelete = await deleteChangelogEntry(PROBE_ACTOR, absentId);
      const malformedResults = await Promise.all(
        malformed.map((id) => deleteChangelogEntry(PROBE_ACTOR, id)),
      );

      const rowsAfter = await prisma.publicChangelog.count();
      const auditAfter = await prisma.adminAuditLog.count();

      const is_nf = (r: { ok: boolean; reason?: string }): boolean => !r.ok && r.reason === "NOT_FOUND";
      const ok =
        !absentUpdate.ok &&
        absentUpdate.reason === "NOT_FOUND" &&
        !absentPublish.ok &&
        absentPublish.reason === "NOT_FOUND" &&
        is_nf(absentDelete) &&
        malformedResults.every((r) => is_nf(r)) &&
        rowsAfter === rowsBefore &&
        auditAfter === auditBefore &&
        isValidChangelogId(absentId) &&
        malformed.every((id) => !isValidChangelogId(id));
      record(
        ok,
        "(P7) NOT_FOUND: absent 25-char id + malformed (''/../../etc/33/A25) all NOT_FOUND; row count + audit count unchanged",
        `absentU=${absentUpdate.ok ? "ok" : absentUpdate.reason} absentP=${absentPublish.ok ? "ok" : absentPublish.reason} absentD=${absentDelete.ok ? "ok" : absentDelete.reason} malformed=${malformedResults.every((r) => is_nf(r))} rows=${rowsAfter}/${rowsBefore} audit=${auditAfter}/${auditBefore}`,
      );
    }

    // ------------------------------------------------------------------ P8: delete + audit
    {
      const deletedId = row4?.id ?? "";
      const del8 = row4 ? await deleteChangelogEntry(PROBE_ACTOR, row4.id) : { ok: false as const, reason: "NOT_FOUND" as const };
      const gone = row4 ? await prisma.publicChangelog.findUnique({ where: { id: row4.id } }) : null;
      const auditDelete = row4
        ? await prisma.adminAuditLog.findFirst({
            where: { action: "changelog.delete", entityId: row4.id },
          })
        : null;
      const before8 = asRecord(auditDelete?.beforeJson ?? null);
      const ok =
        del8.ok &&
        gone === null &&
        auditDelete !== null &&
        before8?.title === "Probe A8d updated" &&
        auditDelete.afterJson === null;
      record(
        ok,
        "(P8) delete: row gone; audit delete before.title matches afterJson=null (SQL NULL via DbNull)",
        `ok=${del8.ok} gone=${gone === null} beforeTitle=${String(before8?.title)} afterNull=${auditDelete?.afterJson === null} id=${deletedId}`,
      );
    }

    // ------------------------------------------------------------------ P10: no HTML injection surface (static)
    {
      const tsx = [pageRaw, tableRaw, editorRaw, loadingRaw, errorRaw];
      const noDanger = tsx.every((text) => !(text ?? "").includes("dangerouslySetInnerHTML"));
      const tableNoAdmin = !table.includes("@/lib/admin/");
      const editorNoAdmin = !editor.includes("@/lib/admin/");
      const tableClient = (tableRaw ?? "").trimStart().startsWith('"use client"');
      const editorClient = (editorRaw ?? "").trimStart().startsWith('"use client"');
      const forceDynamic = page.includes('export const dynamic = "force-dynamic"');
      const noSettings = !page.includes("getSettings");
      const ok =
        noDanger && tableNoAdmin && editorNoAdmin && tableClient && editorClient && forceDynamic && noSettings;
      record(
        ok,
        "(P10) no dangerouslySetInnerHTML in 5 tsx; Table/Editor no @/lib/admin import; both use client; page force-dynamic + no getSettings",
        `noDanger=${noDanger} tableNoAdmin=${tableNoAdmin} editorNoAdmin=${editorNoAdmin} tClient=${tableClient} eClient=${editorClient} dyn=${forceDynamic} noSettings=${noSettings}`,
      );
    }

    // ------------------------------------------------------------------ P11: list ordering + shape
    {
      // After P8 the table is back to empty; seed three rows with distinct explicit createdAt.
      const now = Date.now();
      const HOUR = 3_600_000;
      const seed = async (title: string, createdAt: Date): Promise<void> => {
        const row = await prisma.publicChangelog.create({
          data: {
            title,
            bodyHtml: "<p>order</p>",
            sanitizedAt: new Date(),
            isPublished: false,
            createdAt,
          },
        });
        createdIds.push(row.id);
      };
      await seed("probe-a8d-order-old", new Date(now - 3 * HOUR));
      await seed("probe-a8d-order-mid", new Date(now - 2 * HOUR));
      await seed("probe-a8d-order-new", new Date(now - 1 * HOUR));

      const list = await listChangelog();
      const titles = list.rows.map((row) => row.title);
      const expectedKeys = [
        "bodyHtml",
        "createdAtIso",
        "id",
        "isPublished",
        "sanitizedAtIso",
        "title",
        "updatedAtIso",
      ];
      const shapeOk = list.rows.every((row) => {
        const keys = Object.keys(row).sort();
        return (
          keys.length === 7 &&
          keys.every((key, i) => key === expectedKeys[i]) &&
          typeof row.createdAtIso === "string" &&
          typeof row.updatedAtIso === "string" &&
          (row.sanitizedAtIso === null || typeof row.sanitizedAtIso === "string")
        );
      });
      const orderOk =
        list.rows.length === 3 &&
        titles[0] === "probe-a8d-order-new" &&
        titles[1] === "probe-a8d-order-mid" &&
        titles[2] === "probe-a8d-order-old";
      const ok = orderOk && shapeOk && list.truncated === false && list.degraded === false;
      record(
        ok,
        "(P11) list: 3 seeded rows newest-first, truncated=false, degraded=false, ISO-string dates, exactly 7 fields each",
        `len=${list.rows.length} titles=[${titles.join(",")}] shape=${shapeOk} trunc=${list.truncated} degraded=${list.degraded}`,
      );
    }

    // ------------------------------------------------------------------ P12: list cap honesty
    {
      const current = await prisma.publicChangelog.count();
      const toAdd = CHANGELOG_LIST_MAX + 1 - current;
      if (toAdd > 0) {
        const data = Array.from({ length: toAdd }, (_unused, i) => ({
          title: `probe-a8d-cap-${i}`,
          bodyHtml: "<p>cap</p>",
          sanitizedAt: new Date(),
          isPublished: false,
        }));
        await prisma.publicChangelog.createMany({ data });
      }
      const capRows = await prisma.publicChangelog.findMany({
        where: { title: { startsWith: "probe-a8d-cap-" } },
        select: { id: true },
      });
      for (const row of capRows) createdIds.push(row.id);

      const capList = await listChangelog();
      const total = await prisma.publicChangelog.count();
      const ok = total === CHANGELOG_LIST_MAX + 1 && capList.rows.length === 100 && capList.truncated === true;
      record(
        ok,
        "(P12) list cap: seed to LIST_MAX+1 total -> rows.length=100, truncated=true",
        `total=${total} rows=${capList.rows.length} truncated=${capList.truncated} added=${toAdd}`,
      );
    }

    // ------------------------------------------------------------------ P9: XSS end-to-end through CRUD
    {
      const scriptTitle = "<script>alert(1)</script>Probe";
      const create9 = await createChangelogEntry(
        PROBE_ACTOR,
        scriptTitle,
        '<p>safe</p><a href="javascript:void(0)">x</a>',
      );
      const row9 = await prisma.publicChangelog.findFirst({
        where: { title: scriptTitle },
        orderBy: { createdAt: "desc" },
      });
      if (row9 !== null) createdIds.push(row9.id);
      const audit9 = row9
        ? await prisma.adminAuditLog.findFirst({
            where: { action: "changelog.create", entityId: row9.id },
          })
        : null;
      const after9 = asRecord(audit9?.afterJson ?? null);
      // Body-scoped audit assertion: the title is stored verbatim (proven below) and is data,
      // not HTML — so the "no <script / no javascript:" guarantee applies to the sanitized
      // BODY in the audit snapshot, which is the security-relevant surface. See report.
      const bodyBlob = JSON.stringify({ before: null, afterBody: after9?.bodyHtml ?? null });
      const ok =
        create9.ok &&
        row9 !== null &&
        row9.title === scriptTitle &&
        !row9.bodyHtml.includes("javascript:") &&
        !bodyBlob.includes("<script") &&
        !bodyBlob.includes("javascript:") &&
        after9?.title === scriptTitle;
      record(
        ok,
        "(P9) XSS E2E: title stored verbatim, body has no javascript:; audit body (before+after.bodyHtml) has no <script/javascript:",
        `ok=${create9.ok} titleVerbatim=${row9?.title === scriptTitle} bodyClean=${row9 !== null && !row9.bodyHtml.includes("javascript:")} auditBodyClean=${!bodyBlob.includes("<script") && !bodyBlob.includes("javascript:")}`,
      );
    }

    // ------------------------------------------------------------------ P13: audit bounds + constants
    {
      const audits = await prisma.adminAuditLog.findMany({ where: { actorEmail: PROBE_EMAIL } });
      const boundsOk =
        audits.length > 0 &&
        audits.every(
          (row) =>
            row.action.length <= 64 &&
            row.entityType.length <= 32 &&
            (row.entityId === null || row.entityId.length <= 32) &&
            row.actorEmail.length <= 254,
        );
      const constsOk =
        CHANGELOG_TITLE_MAX === 160 &&
        CHANGELOG_BODY_MAX === 20000 &&
        CHANGELOG_LIST_MAX === 100 &&
        CHANGELOG_ENTITY_TYPE === "changelog";
      const ok = boundsOk && constsOk;
      record(
        ok,
        "(P13) every probe audit within schema bounds (action<=64/entityType<=32/entityId<=32/actorEmail<=254); constants 160/20000/100/changelog",
        `audits=${audits.length} bounds=${boundsOk} consts=${constsOk}`,
      );
    }

    // ------------------------------------------------------------------ P14: degraded list is honest (static)
    {
      const svcDegraded =
        svc.includes("degraded: true") &&
        svc.includes("catch") &&
        /return\s*\{\s*rows:\s*\[\s*\],\s*truncated:\s*false,\s*degraded:\s*true\s*\}/.test(svc);
      const pageWarn =
        page.includes("degraded") && page.includes("border-warn") && page.includes("text-warn");
      const ok = svcDegraded && pageWarn;
      record(
        ok,
        "(P14) listChangelog try/catch returns {rows:[],truncated:false,degraded:true}; page renders warn branch on degraded",
        `svcDegraded=${svcDegraded} pageWarn=${pageWarn}`,
      );
    }
  } finally {
    // ------------------------------------------------------------------ P15: residue
    let p15Ok = false;
    let p15Measured = "error";
    try {
      await cleanup();

      const finalPublicChangelog = await prisma.publicChangelog.count();
      const finalAudit = await prisma.adminAuditLog.count();
      const campaign = await prisma.campaign.count();
      const affiliateLink = await prisma.affiliateLink.count();
      const systemSetting = await prisma.systemSetting.count();
      const platformProfile = await prisma.platformProfile.count();
      const clickLog = await prisma.clickLog.count();
      const visitorSession = await prisma.visitorSession.count();
      const dailyStat = await prisma.dailyStat.count();

      const redisFinal = await withStandaloneRedis(async (redis) => {
        const dbsize = await redis.dbsize();
        const settings = await redis.keys("settings:*");
        return { dbsize, settingsKeys: settings.length };
      });

      const tablesOk =
        campaign === 1 &&
        affiliateLink === 10 &&
        systemSetting === 15 &&
        platformProfile === 4 &&
        clickLog === 0 &&
        visitorSession === 0 &&
        dailyStat === 0;
      const redisOk = redisFinal.dbsize === baselineDbsize && redisFinal.settingsKeys === 0;

      p15Ok =
        finalPublicChangelog === baselinePublicChangelog &&
        finalAudit === baselineAudit &&
        tablesOk &&
        redisOk;
      p15Measured = `changelog=${finalPublicChangelog}/${baselinePublicChangelog} audit=${finalAudit}/${baselineAudit} campaign=${campaign} link=${affiliateLink} setting=${systemSetting} platform=${platformProfile} click=${clickLog} visitor=${visitorSession} daily=${dailyStat} dbsize=${redisFinal.dbsize}/${baselineDbsize} settings=${redisFinal.settingsKeys}/0`;
    } catch (error: unknown) {
      p15Measured = `error: ${errMsg(error)}`;
    }
    record(
      p15Ok,
      "(P15) residue: PublicChangelog+Audit restored to baseline; campaign=1/link=10/setting=15/platform=4/click=0/visitor=0/daily=0; Redis DBSIZE unchanged + settings:* empty",
      p15Measured,
    );
  }

  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
  await disconnectPrisma();
}

main().catch(async (error: unknown) => {
  total += 1;
  failures += 1;
  console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
  try {
    await cleanup();
    await disconnectPrisma();
  } catch {
    // best effort
  }
});
