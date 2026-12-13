// A8c gate — /admin/security: live gauge over the per-IP rate-limit counter families
// (rl:ip:min:* / rl:ip:day:*), masking fail-safe, opaque HMAC token, and the two bounded write
// operations (unblock one IP, flush IP counters). Static contract + Redis-backed behaviour +
// snapshot/restore residue (D61/D57).
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a8c_security.ts
//
// Exactly 16 checks (P0–P15); TOTAL=16 FAILURES=0 is the expected result.

import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  deriveKeyToken,
  flushIpCounters,
  getSecurityGauge,
  maskIpPart,
  unblockByToken,
  type SecurityActor,
} from "@/lib/admin/security";
import { waitForRedisReady } from "@/lib/analytics/retention";
import {
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const SVC = "src/lib/admin/security.ts";
const ACTIONS = "src/app/(admin)/admin/_actions/security.ts";
const PAGE = "src/app/(admin)/admin/security/page.tsx";
const TABLE = "src/app/(admin)/admin/security/SecurityTable.tsx";
const FLUSH = "src/app/(admin)/admin/security/FlushButton.tsx";
const LOADING = "src/app/(admin)/admin/security/loading.tsx";
const ERROR = "src/app/(admin)/admin/security/error.tsx";
const GATES_MJS = "scripts/verify-gates.mjs";
const TSCONFIG_PROBE = "tsconfig.probe.json";

const Q5_LABEL = "Dữ liệu tức thời trên RAM — không lưu lịch sử";

const PROBE_EMAIL = "probe-a8c@local";
const PROBE_ACTOR: SecurityActor = { actorId: null, actorEmail: PROBE_EMAIL };

const KEY_MIN_10 = "rl:ip:min:v4:203.0.113.10";
const KEY_DAY_10 = "rl:ip:day:v4:203.0.113.10";
const KEY_MIN_11 = "rl:ip:min:v4:203.0.113.11";
const KEY_MIN_220 = "rl:ip:min:v4:203.0.113.220";
const KEY_MIN_221 = "rl:ip:min:v4:203.0.113.221";
const KEY_MIN_230 = "rl:ip:min:v4:203.0.113.230";
const KEY_DAY_230 = "rl:ip:day:v4:203.0.113.230";

const SENT_LOGIN = "rl:login:min:v4:203.0.113.99";
const SENT_CLAIM = "rl:claim:reject:min:v4:203.0.113.99";
const SENT_TOKC = "tokc:probea8c";
const CFGVER = "cfgver:counter";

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

// Module scope so the catch handler can clean up even when a check throws mid-run.
let probeKeys: string[] = [];
const sentinelKeys: string[] = [];

type SnapEntry = { readonly value: string | null; readonly ttl: number };
let snapshot = new Map<string, SnapEntry>();

async function snapshotIpKeys(redis: ReturnType<typeof getRedis>): Promise<Map<string, SnapEntry>> {
  const map = new Map<string, SnapEntry>();
  for (const prefix of [REDIS_KEY_PREFIX_RATE_IP_MIN, REDIS_KEY_PREFIX_RATE_IP_DAY]) {
    let cursor = "0";
    do {
      const [next, batch] = await redis.scan(cursor, "MATCH", prefix + "*", "COUNT", 500);
      cursor = next;
      for (const key of batch) {
        const value = await redis.get(key);
        const ttl = await redis.ttl(key);
        map.set(key, { value, ttl });
      }
    } while (cursor !== "0");
  }
  return map;
}

async function scanIpKeys(redis: ReturnType<typeof getRedis>): Promise<string[]> {
  const keys: string[] = [];
  for (const prefix of [REDIS_KEY_PREFIX_RATE_IP_MIN, REDIS_KEY_PREFIX_RATE_IP_DAY]) {
    let cursor = "0";
    do {
      const [next, batch] = await redis.scan(cursor, "MATCH", prefix + "*", "COUNT", 500);
      cursor = next;
      for (const key of batch) keys.push(key);
    } while (cursor !== "0");
  }
  return keys;
}

/** Delete every probe-created IP key by EXACT name (never a wildcard), then forget them. */
async function deleteTracked(redis: ReturnType<typeof getRedis>): Promise<void> {
  if (probeKeys.length > 0) {
    await redis.unlink(...probeKeys);
  }
  probeKeys = [];
}

async function seed(
  redis: ReturnType<typeof getRedis>,
  key: string,
  value: string,
  ttlSec: number,
): Promise<void> {
  await redis.set(key, value, "EX", ttlSec);
  probeKeys.push(key);
}

function toCount(raw: unknown): number {
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : 0;
}

async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  // ------------------------------------------------------------------ static sources
  const svcRaw = tryRead(SVC);
  const actionsRaw = tryRead(ACTIONS);
  const pageRaw = tryRead(PAGE);
  const tableRaw = tryRead(TABLE);
  const flushRaw = tryRead(FLUSH);
  const loadingRaw = tryRead(LOADING);
  const errorRaw = tryRead(ERROR);

  const svc = stripComments(svcRaw ?? "");
  const actions = stripComments(actionsRaw ?? "");
  const page = stripComments(pageRaw ?? "");
  const table = stripComments(tableRaw ?? "");
  const flush = stripComments(flushRaw ?? "");

  // ------------------------------------------------------------------ P0: scope + registration
  {
    const files = [
      svcRaw,
      actionsRaw,
      pageRaw,
      tableRaw,
      flushRaw,
      loadingRaw,
      errorRaw,
    ];
    const allExist = files.every((text) => text !== null && text.length > 0);

    const gatesSrc = stripComments(tryRead(GATES_MJS) ?? "");
    const a8bLit = '"_probe_a8b_visitors"';
    const a8cLit = '"_probe_a8c_security"';
    const d59Lit = '"_probe_d59_gate"';
    const idxA8b = gatesSrc.indexOf(a8bLit);
    const idxA8c = gatesSrc.indexOf(a8cLit);
    const idxD59 = gatesSrc.indexOf(d59Lit);
    const present = idxA8c >= 0;
    const ordered = idxA8b >= 0 && idxA8c >= 0 && idxD59 >= 0 && idxA8b < idxA8c && idxA8c < idxD59;
    // Adjacency: nothing but a comma/whitespace between the a8b literal and the a8c literal.
    const adjacencyClean =
      idxA8b >= 0 && idxA8c > idxA8b && !gatesSrc.slice(idxA8b + a8bLit.length, idxA8c).includes('"');

    const tsconfig = stripComments(tryRead(TSCONFIG_PROBE) ?? "");
    const tsconfigHas = tsconfig.includes('"log/_probe_a8c_security.ts"');

    const ok = allExist && present && ordered && adjacencyClean && tsconfigHas;
    record(
      ok,
      "(P0) 7 src files exist; GATES has _probe_a8c_security right after _probe_a8b_visitors, before _probe_d59_gate; tsconfig includes probe",
      `files=${allExist} present=${present} ordered=${ordered} adjacent=${adjacencyClean} tsconfig=${tsconfigHas}`,
    );
  }

  // ------------------------------------------------------------------ P1: SCAN discipline
  {
    const hasScan = svc.includes(".scan(");
    const hasCount = svc.includes('"COUNT"');
    const has200 = svc.includes("200");
    const noKeys = !svc.includes(".keys(");
    const maxGauge = svc.includes("MAX_GAUGE_KEYS = 200");
    const ok = hasScan && hasCount && has200 && noKeys && maxGauge;
    record(
      ok,
      "(P1) SCAN with COUNT 200, never KEYS, MAX_GAUGE_KEYS = 200",
      `scan=${hasScan} count=${hasCount} 200=${has200} noKeys=${noKeys} maxGauge=${maxGauge}`,
    );
  }

  // ------------------------------------------------------------------ P2: UNLINK only
  {
    const hasUnlink = svc.includes(".unlink(");
    const noDel = !svc.includes(".del(") && !actions.includes(".del(");
    const noFlush = !/flushdb|flushall/i.test(svc) && !/flushdb|flushall/i.test(actions);
    const ok = hasUnlink && noDel && noFlush;
    record(
      ok,
      "(P2) .unlink( present; no .del(, flushdb, flushall in service/actions",
      `unlink=${hasUnlink} noDel=${noDel} noFlush=${noFlush}`,
    );
  }

  // ------------------------------------------------------------------ P3: family isolation
  {
    const forbidden = [
      "REDIS_KEY_PREFIX_REJECT_COUNTER",
      "REDIS_KEY_PREFIX_RATE_LOGIN_MIN",
      "REDIS_KEY_PREFIX_CLAIM_REJECT_MIN",
      "REDIS_KEY_PREFIX_TOKEN",
      "REDIS_KEY_PREFIX_CLAIM_OK",
      "REDIS_KEY_PREFIX_SETTING",
      "REDIS_KEY_VERSION_COUNTER",
    ];
    const leaks = forbidden.filter((name) => svc.includes(name));
    const usesTheTwo =
      svc.includes("REDIS_KEY_PREFIX_RATE_IP_MIN") && svc.includes("REDIS_KEY_PREFIX_RATE_IP_DAY");
    const ok = leaks.length === 0 && usesTheTwo;
    record(
      ok,
      "(P3) service references ONLY the two IP prefixes (no reject/login/claim/token/setting/version)",
      `leaks=${leaks.length === 0 ? "none" : leaks.join(",")} twoIp=${usesTheTwo}`,
    );
  }

  // ------------------------------------------------------------------ P4: maskIpPart pure cases
  {
    const c1 = maskIpPart("v4:203.0.113.7");
    const c2 = maskIpPart("v6:2001:db8:0:0");
    const c3 = maskIpPart("unknown");
    const c4 = maskIpPart("v4:999.1.2.3");
    const c5 = maskIpPart("203.0.113.7");
    const ok =
      c1 === "203.0.xxx.xxx" &&
      c2 === "2001:db8:0:0::/64" &&
      c3 === "unknown" &&
      c4 === "unknown" &&
      c5 === "unknown";
    record(
      ok,
      "(P4) maskIpPart: v4 quad, v6 /64, unknown, invalid quad->unknown, bare ip->unknown",
      `v4=${c1} v6=${c2} unknown=${c3} badQuad=${c4} bare=${c5}`,
    );
  }

  // ------------------------------------------------------------------ P5: token derivation
  {
    const key = "rl:ip:min:v4:203.0.113.10";
    const t1 = deriveKeyToken(key);
    const t1b = deriveKeyToken(key);
    const t2 = deriveKeyToken("rl:ip:min:v4:203.0.113.11");
    const hexOk = /^[0-9a-f]{64}$/.test(t1);
    const deterministic = t1 === t1b;
    const distinct = t1 !== t2;
    const expected = createHmac("sha256", getEnv().ADMIN_SESSION_SECRET)
      .update("security-unblock:" + key)
      .digest("hex");
    const matchesIndependent = t1 === expected;
    const ok = hexOk && deterministic && distinct && matchesIndependent;
    record(
      ok,
      "(P5) deriveKeyToken: 64 lowercase hex, deterministic, distinct, matches independent HMAC",
      `hex=${hexOk} deterministic=${deterministic} distinct=${distinct} independent=${matchesIndependent}`,
    );
  }

  // ------------------------------------------------------------------ P6: action gate
  {
    const hasUseServer = actionsRaw !== null && actionsRaw.includes('"use server"');
    const gateCount = (actions.match(/const actor = await resolveActor\(await assertAdmin\("admin\.write"\)\);/g) ?? [])
      .length;
    const bothGated = gateCount === 2;
    const errStrings =
      actions.includes("Mã gỡ chặn không hợp lệ.") &&
      actions.includes("Không tìm thấy bộ đếm tương ứng.") &&
      actions.includes("Redis không khả dụng — không gỡ được chặn.") &&
      actions.includes("Redis không khả dụng — không xóa được bộ đếm.");
    const noRawEcho = !actions.includes(".message") && !/String\(\s*error/.test(actions);
    const ok = hasUseServer && bothGated && errStrings && noRawEcho;
    record(
      ok,
      "(P6) both actions gated by resolveActor(await assertAdmin(\"admin.write\")) first; constant errors; no raw echo",
      `useServer=${hasUseServer} gateCount=${gateCount} errStrings=${errStrings} noRawEcho=${noRawEcho}`,
    );
  }

  // ------------------------------------------------------------------ P7: client boundary + page
  {
    const tableClient = (tableRaw ?? "").includes('"use client"');
    const flushClient = (flushRaw ?? "").includes('"use client"');
    const tableClean =
      !table.includes("@/lib/admin/security") &&
      !table.includes("@/lib/db/redis") &&
      !table.includes("server-only");
    const flushClean =
      !flush.includes("@/lib/admin/security") &&
      !flush.includes("@/lib/db/redis") &&
      !flush.includes("server-only");
    const forceDynamic = page.includes('export const dynamic = "force-dynamic"');
    const callsGetSettings = page.includes('getSettings(["ip_rate_limit_min", "ip_rate_limit_day"])');
    const callsGauge = page.includes("getSecurityGauge");
    const hasLabel = (pageRaw ?? "").includes(Q5_LABEL);
    const newFiles = [svcRaw, actionsRaw, pageRaw, tableRaw, flushRaw, loadingRaw, errorRaw];
    const noHashChip = newFiles.every((text) => !(text ?? "").includes("HashChip"));
    const ok =
      tableClient &&
      flushClient &&
      tableClean &&
      flushClean &&
      forceDynamic &&
      callsGetSettings &&
      callsGauge &&
      hasLabel &&
      noHashChip;
    record(
      ok,
      "(P7) clients: use client, no server-only/service/db imports; page: force-dynamic, getSettings(ip limits)+gauge, Q5 label; no HashChip",
      `tClient=${tableClient} fClient=${flushClient} tClean=${tableClean} fClean=${flushClean} dyn=${forceDynamic} settings=${callsGetSettings} gauge=${callsGauge} label=${hasLabel} noHash=${noHashChip}`,
    );
  }

  // ------------------------------------------------------------------ P8: settings-free service
  {
    const ok = !svc.includes("getSettings") && !svc.includes("getDashboardData");
    record(
      ok,
      "(P8) service has no getSettings/getDashboardData import or call",
      `clean=${ok}`,
    );
  }

  // ------------------------------------------------------------------ DB/Redis-backed section
  const baselineClick = await prisma.clickLog.count();
  const baselineVisitor = await prisma.visitorSession.count();
  const baselineDailyStat = await prisma.dailyStat.count();
  const baselineAudit = await prisma.adminAuditLog.count();
  let baselineSettingsKeys = 0;
  {
    let cursor = "0";
    do {
      const [next, batch] = await redis.scan(cursor, "MATCH", "settings:*", "COUNT", 200);
      cursor = next;
      baselineSettingsKeys += batch.length;
    } while (cursor !== "0");
  }
  const baselineDbsize = await redis.dbsize();

  // MANDATORY snapshot before any write (D61/D57).
  snapshot = await snapshotIpKeys(redis);

  try {
    // ------------------------------------------------------------------ P9: gauge read
    await seed(redis, KEY_MIN_10, "4", 60);
    await seed(redis, KEY_DAY_10, "60", 86_400);
    await seed(redis, KEY_MIN_11, "11", 60);

    const gauge = await getSecurityGauge({ min: 10, day: 60 });
    const r0 = gauge.rows[0];
    const r1 = gauge.rows[1];
    const r2 = gauge.rows[2];
    const tokDay10 = deriveKeyToken(KEY_DAY_10);
    const tokMin11 = deriveKeyToken(KEY_MIN_11);
    const tokMin10 = deriveKeyToken(KEY_MIN_10);
    const ok9 =
      gauge.degraded === false &&
      gauge.rows.length === 3 &&
      r0 !== undefined &&
      r1 !== undefined &&
      r2 !== undefined &&
      r0.count === 60 &&
      r0.window === "day" &&
      r0.masked === "203.0.xxx.xxx" &&
      r0.token === tokDay10 &&
      r1.count === 11 &&
      r1.window === "min" &&
      r1.token === tokMin11 &&
      r2.count === 4 &&
      r2.window === "min" &&
      r2.token === tokMin10;
    record(
      ok9,
      "(P9) gauge: 3 rows, correct masked/window/count/token, sorted count DESC, degraded=false",
      `rows=${gauge.rows.length} c=${gauge.rows.map((r) => r.count).join(",")} degraded=${gauge.degraded}`,
    );

    // ------------------------------------------------------------------ P10: boundary
    const dayRow = gauge.rows.find((r) => r.window === "day" && r.count === 60);
    const minRow = gauge.rows.find((r) => r.window === "min" && r.count === 11);
    const ok10 = dayRow?.overLimit === false && minRow?.overLimit === true;
    record(
      ok10,
      "(P10) boundary: count==limit(60) not over-limit; count>limit(11>10) over-limit",
      `day60=${dayRow?.overLimit} min11=${minRow?.overLimit}`,
    );

    // Clear P9 keys before the cap test so exactly the P11 set exists.
    await deleteTracked(redis);

    // ------------------------------------------------------------------ P11: cap
    const pipe = redis.pipeline();
    const capKeys: string[] = [];
    for (let i = 10; i <= 210; i += 1) {
      const key = `rl:ip:min:v4:203.0.113.${i}`;
      pipe.set(key, "5", "EX", 60);
      capKeys.push(key);
    }
    await pipe.exec();
    probeKeys.push(...capKeys);

    const capGauge = await getSecurityGauge({ min: 10, day: 60 });
    const ok11 = capGauge.rows.length === 200 && capGauge.truncated === true;
    record(
      ok11,
      "(P11) cap: 201 keys -> rows.length===200, truncated===true",
      `rows=${capGauge.rows.length} truncated=${capGauge.truncated}`,
    );
    await deleteTracked(redis);

    // ------------------------------------------------------------------ P12: unblock happy path
    await seed(redis, KEY_MIN_220, "7", 60);
    await seed(redis, KEY_MIN_221, "3", 60);
    const token220 = deriveKeyToken(KEY_MIN_220);
    const beforeUnblock = await redis.get(KEY_MIN_221);
    const unblock = await unblockByToken(PROBE_ACTOR, token220);
    const afterTarget = await redis.get(KEY_MIN_220);
    const siblingStill = await redis.get(KEY_MIN_221);

    const audits = await prisma.adminAuditLog.findMany({
      where: { actorEmail: PROBE_EMAIL, action: "security.unblock" },
    });
    const audit = audits[0];
    const before = (audit?.beforeJson ?? null) as Record<string, unknown> | null;
    const auditBlob =
      JSON.stringify(audit?.beforeJson ?? null) + JSON.stringify(audit?.afterJson ?? null);
    const ok12 =
      unblock.ok === true &&
      unblock.masked === "203.0.xxx.xxx" &&
      unblock.window === "min" &&
      afterTarget === null &&
      beforeUnblock === "3" &&
      siblingStill === "3" &&
      audits.length === 1 &&
      // AdminAuditLog.entityId is @db.VarChar(32); the 64-hex token is stored as a 32-char
      // prefix (opaque, still HMAC output). This is the one declared deviation from the
      // literal "entityId=token".
      audit?.entityId === token220.slice(0, 32) &&
      before?.masked === "203.0.xxx.xxx" &&
      !auditBlob.includes("203.0.113");
    record(
      ok12,
      "(P12) unblock: ok, key gone, sibling kept, 1 audit action=security.unblock masked, no full dotted quad in audit",
      `ok=${unblock.ok} gone=${afterTarget === null} sibling=${siblingStill} audits=${audits.length} masked=${String(before?.masked)} noIp=${!auditBlob.includes("203.0.113")}`,
    );

    // ------------------------------------------------------------------ P13: unblock rejects
    const dbsizeBefore13 = await redis.dbsize();
    const rz1 = await unblockByToken(PROBE_ACTOR, "zzz");
    const rz2 = await unblockByToken(PROBE_ACTOR, "0".repeat(63));
    const rz3 = await unblockByToken(PROBE_ACTOR, "a".repeat(64));
    const dbsizeAfter13 = await redis.dbsize();
    const siblingAfterRejects = await redis.get(KEY_MIN_221);
    const ok13 =
      rz1.ok === false &&
      rz1.reason === "INVALID_TOKEN" &&
      rz2.ok === false &&
      rz2.reason === "INVALID_TOKEN" &&
      rz3.ok === false &&
      rz3.reason === "NOT_FOUND" &&
      dbsizeBefore13 === dbsizeAfter13 &&
      siblingAfterRejects === "3";
    record(
      ok13,
      "(P13) rejects: zzz/63hex -> INVALID_TOKEN, unknown 64hex -> NOT_FOUND, no key deleted",
      `r1=${rz1.ok ? "ok" : rz1.reason} r2=${rz2.ok ? "ok" : rz2.reason} r3=${rz3.ok ? "ok" : rz3.reason} dbsizeSame=${dbsizeBefore13 === dbsizeAfter13} sibling=${siblingAfterRejects}`,
    );
    // Clear P12 sibling before flush isolation.
    await deleteTracked(redis);

    // ------------------------------------------------------------------ P14: flush isolation
    await seed(redis, KEY_MIN_230, "2", 60);
    await seed(redis, KEY_DAY_230, "20", 86_400);
    await redis.set(SENT_LOGIN, "7", "EX", 600);
    sentinelKeys.push(SENT_LOGIN);
    await redis.set(SENT_CLAIM, "9", "EX", 600);
    sentinelKeys.push(SENT_CLAIM);
    await redis.set(SENT_TOKC, "1", "EX", 600);
    sentinelKeys.push(SENT_TOKC);

    const loginTtlBefore = await redis.ttl(SENT_LOGIN);
    const claimTtlBefore = await redis.ttl(SENT_CLAIM);
    const tokcTtlBefore = await redis.ttl(SENT_TOKC);
    const cfgverBefore = await redis.get(CFGVER);

    const flushResult = await flushIpCounters(PROBE_ACTOR);
    const probeIpAfter = await scanIpKeys(redis);
    const loginVal = await redis.get(SENT_LOGIN);
    const claimVal = await redis.get(SENT_CLAIM);
    const tokcVal = await redis.get(SENT_TOKC);
    const loginTtlAfter = await redis.ttl(SENT_LOGIN);
    const claimTtlAfter = await redis.ttl(SENT_CLAIM);
    const tokcTtlAfter = await redis.ttl(SENT_TOKC);
    const cfgverAfter = await redis.get(CFGVER);
    const flushAudits = await prisma.adminAuditLog.findMany({
      where: { actorEmail: PROBE_EMAIL, action: "security.flush" },
    });

    const ttlClose = (before: number, after: number): boolean =>
      after > 0 && after <= before && after >= before - 5;
    const sentinelsOk =
      loginVal === "7" &&
      claimVal === "9" &&
      tokcVal === "1" &&
      ttlClose(loginTtlBefore, loginTtlAfter) &&
      ttlClose(claimTtlBefore, claimTtlAfter) &&
      ttlClose(tokcTtlBefore, tokcTtlAfter);
    const ok14 =
      flushResult.ok === true &&
      flushResult.deleted >= 2 &&
      probeIpAfter.length === 0 &&
      sentinelsOk &&
      cfgverBefore === cfgverAfter &&
      flushAudits.length === 1;
    record(
      ok14,
      "(P14) flush: ok, deleted>=2, all IP keys gone, sentinels+TTL intact, cfgver unchanged, 1 flush audit",
      `ok=${flushResult.ok} deleted=${flushResult.ok ? flushResult.deleted : "n/a"} ipLeft=${probeIpAfter.length} sentinels=${sentinelsOk} cfgverSame=${cfgverBefore === cfgverAfter} flushAudits=${flushAudits.length}`,
    );
  } finally {
    // ------------------------------------------------------------------ P15: residue
    let p15Ok = false;
    let p15Measured = "error";
    try {
      await deleteTracked(redis);
      if (sentinelKeys.length > 0) {
        await redis.unlink(...sentinelKeys);
      }
      // Restore any pre-existing IP key that changed or vanished.
      for (const [key, entry] of snapshot) {
        if (entry.value === null) continue;
        await redis.set(key, entry.value);
        if (entry.ttl > 0) {
          await redis.expire(key, entry.ttl);
        } else if (entry.ttl === -1) {
          await redis.persist(key);
        }
      }
      await prisma.adminAuditLog.deleteMany({ where: { actorEmail: PROBE_EMAIL } });

      const finalClick = await prisma.clickLog.count();
      const finalVisitor = await prisma.visitorSession.count();
      const finalDailyStat = await prisma.dailyStat.count();
      const finalAudit = await prisma.adminAuditLog.count();
      const finalDbsize = await redis.dbsize();

      let settingsKeys = 0;
      let settingsCursor = "0";
      do {
        const [next, batch] = await redis.scan(settingsCursor, "MATCH", "settings:*", "COUNT", 200);
        settingsCursor = next;
        settingsKeys += batch.length;
      } while (settingsCursor !== "0");

      const leftover = await scanIpKeys(redis);
      const noProbeIp = !leftover.some((key) => key.includes("203.0.113."));

      p15Ok =
        finalClick === baselineClick &&
        finalVisitor === baselineVisitor &&
        finalDailyStat === baselineDailyStat &&
        finalAudit === baselineAudit &&
        finalDbsize === baselineDbsize &&
        settingsKeys === baselineSettingsKeys &&
        noProbeIp;
      p15Measured = `click=${finalClick}/${baselineClick} visitor=${finalVisitor}/${baselineVisitor} dailyStat=${finalDailyStat}/${baselineDailyStat} audit=${finalAudit}/${baselineAudit} dbsize=${finalDbsize}/${baselineDbsize} settings=${settingsKeys}/${baselineSettingsKeys} noIp=${noProbeIp}`;
    } catch (error: unknown) {
      p15Measured = `error: ${errMsg(error)}`;
    }
    record(
      p15Ok,
      "(P15) residue: ClickLog/VisitorSession/DailyStat/AdminAuditLog + Redis DBSIZE + settings:* + no probe IP key",
      p15Measured,
    );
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
    const redis = getRedis();
    await deleteTracked(redis);
    if (sentinelKeys.length > 0) {
      await redis.unlink(...sentinelKeys);
    }
    for (const [key, entry] of snapshot) {
      if (entry.value === null) continue;
      await redis.set(key, entry.value);
      if (entry.ttl > 0) {
        await redis.expire(key, entry.ttl);
      } else if (entry.ttl === -1) {
        await redis.persist(key);
      }
    }
    await getPrisma().adminAuditLog.deleteMany({ where: { actorEmail: PROBE_EMAIL } });
    await disconnectPrisma();
    await disconnectRedis();
  } catch {
    // best effort
  }
});
