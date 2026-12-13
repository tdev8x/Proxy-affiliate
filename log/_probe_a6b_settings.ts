// A6b.1 gate — settings WRITE path: the service layer (validate via registry -> write DB ->
// audit, all in ONE transaction -> best-effort cache invalidation after commit) plus the two
// Server Actions' static auth gate, proven headlessly with full snapshot/restore.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0. Every
// SystemSetting row / AdminAuditLog row / Redis key it touches is restored in the finally, so
// the suite's residue stays at zero (SystemSetting back to its snapshot, AdminAuditLog back to
// its count, cfgver:counter back to its value, zero settings:* keys).
//
// Run: npx tsx --conditions=react-server log/_probe_a6b_settings.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import {
  REDIS_KEY_PREFIX_SETTING,
  REDIS_KEY_VERSION_COUNTER,
} from "@/lib/config/constants";
import {
  SETTING_KEYS,
  isSettingKey,
  parseStored,
  settingDefault,
} from "@/lib/settings/registry";
import {
  setSafeMode,
  updateSetting,
  type SettingActor,
  type SettingWriteResult,
} from "@/lib/admin/settings";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const CFGVER_KEY = `${REDIS_KEY_VERSION_COUNTER}`;
const SETTINGS_PATTERN = `${REDIS_KEY_PREFIX_SETTING}*`;
const SCAN_COUNT = 100;

type RedisClient = ReturnType<typeof getRedis>;
type PrismaClient = ReturnType<typeof getPrisma>;

type SystemSettingSnapshot = {
  readonly key: string;
  readonly valueJson: unknown;
  readonly updatedById: string | null;
  readonly updatedAt: Date;
};

type RedisSettingState = {
  readonly value: string | null;
  readonly ttl: number;
};

type Residue = {
  readonly systemSettings: number;
  readonly audit: number;
  readonly cfgver: number | null;
  readonly settingsKeys: number;
};

let failures = 0;
let total = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function jsonEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

async function waitForRedisReady(redis: RedisClient): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 5000);
    redis.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

async function scanSettingsKeys(redis: RedisClient): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "0";
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", SETTINGS_PATTERN, "COUNT", SCAN_COUNT);
    cursor = next;
    for (const key of batch) keys.push(key);
  } while (cursor !== "0");
  return keys.sort();
}

async function readCfgver(redis: RedisClient): Promise<number | null> {
  const raw = await redis.get(CFGVER_KEY);
  return raw === null ? null : Number.parseInt(raw, 10);
}

async function snapshotSystemSettings(prisma: PrismaClient): Promise<Map<string, SystemSettingSnapshot>> {
  const rows = await prisma.systemSetting.findMany({
    select: { key: true, valueJson: true, updatedById: true, updatedAt: true },
  });
  const map = new Map<string, SystemSettingSnapshot>();
  for (const row of rows) {
    map.set(row.key, row);
  }
  return map;
}

async function snapshotRedis(
  redis: RedisClient,
): Promise<{ cfgver: number | null; settings: Map<string, RedisSettingState> }> {
  const cfgver = await readCfgver(redis);
  const settings = new Map<string, RedisSettingState>();
  for (const key of await scanSettingsKeys(redis)) {
    const value = await redis.get(key);
    const ttl = await redis.ttl(key);
    settings.set(key, { value, ttl });
  }
  return { cfgver, settings };
}

async function captureResidue(prisma: PrismaClient, redis: RedisClient): Promise<Residue> {
  return {
    systemSettings: await prisma.systemSetting.count(),
    audit: await prisma.adminAuditLog.count(),
    cfgver: await readCfgver(redis),
    settingsKeys: (await scanSettingsKeys(redis)).length,
  };
}

function residuesEqual(a: Residue, b: Residue): boolean {
  return (
    a.systemSettings === b.systemSettings &&
    a.audit === b.audit &&
    a.cfgver === b.cfgver &&
    a.settingsKeys === b.settingsKeys
  );
}

function sysMapsEqual(
  a: Map<string, SystemSettingSnapshot>,
  b: Map<string, SystemSettingSnapshot>,
): boolean {
  if (a.size !== b.size) return false;
  for (const [key, s] of a) {
    const t = b.get(key);
    if (t === undefined) return false;
    if (s.updatedById !== t.updatedById) return false;
    if (s.updatedAt.getTime() !== t.updatedAt.getTime()) return false;
    if (!jsonEqual(s.valueJson, t.valueJson)) return false;
  }
  return true;
}

function fmtResidue(r: Residue): string {
  return `sys=${r.systemSettings} audit=${r.audit} cfgver=${r.cfgver === null ? "null" : r.cfgver} settingsKeys=${r.settingsKeys}`;
}

function reasonOf(result: SettingWriteResult): string {
  return result.ok ? "ok" : result.reason;
}

async function readSource(relativePath: string): Promise<string> {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  // A REAL existing admin — never fabricate a uid: SystemSetting.updatedById is a FK to
  // AdminUser.id, so a synthetic id would violate it.
  const admin = await prisma.adminUser.findFirst();
  if (admin === null) {
    record(
      false,
      "(PRECOND) a real AdminUser row exists to resolve a non-fabricated actor",
      "adminRow=absent",
    );
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    process.exitCode = 1;
    await disconnectPrisma();
    await disconnectRedis();
    return;
  }

  const actor: SettingActor = { actorId: admin.id, actorEmail: admin.email };

  // The audit row's createdAt is generated by Postgres (`@default(now())`), NOT by Node. In dev
  // the host and the Postgres container can differ by hours; using `new Date()` here makes the
  // `createdAt >= probeStart` cleanup miss every row the probe created and leak audit rows.
  // Take the marker from the SAME clock that stamps the rows, plus a small safety margin.
  const dbRows = await prisma.$queryRaw<{ db_now: Date }[]>`SELECT CURRENT_TIMESTAMP AS db_now`;
  const dbNow = dbRows[0]?.db_now;
  if (!(dbNow instanceof Date)) {
    record(false, "(S0) Postgres clock is readable for the cleanup marker", "db_now=missing");
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    await disconnectPrisma();
    await disconnectRedis();
    return;
  }
  const probeStart = new Date(dbNow.getTime() - 2_000);
  const hostClock = new Date();
  const clockSkewSeconds = Math.round((hostClock.getTime() - dbNow.getTime()) / 1000);
  record(
    Math.abs(clockSkewSeconds) < 60,
    "(S0) Postgres and Node clocks agree within 60s (cleanup marker is valid)",
    `db=${dbNow.toISOString()} host=${hostClock.toISOString()} skewSeconds=${clockSkewSeconds}`,
  );
  const sysSnapshot = await snapshotSystemSettings(prisma);
  const auditSnapshot = await prisma.adminAuditLog.count();
  const redisSnapshot = await snapshotRedis(redis);

  const touchedKeys = new Set<string>();

  // The actions module may fail to load in this node context (e.g. Next internals); that must
  // never crash the probe. Check (S13) reads the source text directly and still runs.
  let actionsLoadOk = false;
  try {
    await import("@/app/(admin)/admin/_actions/settings");
    actionsLoadOk = true;
  } catch {
    actionsLoadOk = false;
  }

  try {
    // ------------------------------------------------------------------ S1-S4: pure registry
    // (S1) exactly 15 keys.
    record(
      SETTING_KEYS.length === 15,
      "(S1) SETTING_KEYS.length === 15",
      `length=${SETTING_KEYS.length}`,
    );

    // (S2) isSettingKey true for every registry key.
    {
      const allValid = SETTING_KEYS.every((key) => isSettingKey(key));
      record(
        allValid,
        "(S2) isSettingKey(k) true for every registry key",
        `keys=${SETTING_KEYS.length} allValid=${allValid}`,
      );
    }

    // (S3) isSettingKey false for a bogus key.
    {
      const bogus = isSettingKey("bogus");
      record(bogus === false, '(S3) isSettingKey("bogus") === false', `bogus=${bogus}`);
    }

    // (S4) registry self-consistency: every default parses back non-null through parseStored.
    {
      const bad = SETTING_KEYS.filter((key) => parseStored(key, settingDefault(key)) === null);
      record(
        bad.length === 0,
        "(S4) parseStored(key, settingDefault(key)) !== null for all 15 keys",
        `ok=${SETTING_KEYS.length - bad.length}/${SETTING_KEYS.length} badKeys=[${bad.join(",")}]`,
      );
    }

    // ------------------------------------------------------------------ S5: UNKNOWN_KEY, zero residue
    {
      const before = await captureResidue(prisma, redis);
      const result = await updateSetting(actor, "no_such_key", true);
      const after = await captureResidue(prisma, redis);
      const ok =
        result.ok === false && result.reason === "UNKNOWN_KEY" && residuesEqual(before, after);
      record(
        ok,
        "(S5) updateSetting(no_such_key) -> UNKNOWN_KEY, zero residue",
        `reason=${reasonOf(result)} before=[${fmtResidue(before)}] after=[${fmtResidue(after)}]`,
      );
    }

    // ------------------------------------------------------------------ S6: INVALID_VALUE, zero residue
    async function invalidValueCheck(
      id: string,
      key: string,
      value: unknown,
    ): Promise<void> {
      const before = await captureResidue(prisma, redis);
      const result = await updateSetting(actor, key, value);
      const after = await captureResidue(prisma, redis);
      const ok =
        result.ok === false && result.reason === "INVALID_VALUE" && residuesEqual(before, after);
      record(
        ok,
        `(${id}) updateSetting(${key}=${JSON.stringify(value)}) -> INVALID_VALUE, zero residue`,
        `reason=${reasonOf(result)} before=[${fmtResidue(before)}] after=[${fmtResidue(after)}]`,
      );
    }

    await invalidValueCheck("S6a", "interstitial_delay_ms", 20000);
    await invalidValueCheck("S6b", "geo_routing_mode", "BOGUS");
    await invalidValueCheck("S6c", "safe_mode_until", -1);
    await invalidValueCheck("S6d", "global_fallback_url", "ftp://x");

    // ------------------------------------------------------------------ S7: happy bool false -> true
    {
      // Establish a deterministic before-state=false so beforeJson is provably false; then the
      // marker time-window isolates THIS write's single audit row from the setup write.
      const setup = await updateSetting(actor, "platform_split_enabled", false);
      const marker = new Date();
      const cfgverBefore = await readCfgver(redis);
      const result = await updateSetting(actor, "platform_split_enabled", true);
      const cfgverAfter = await readCfgver(redis);

      const row = await prisma.systemSetting.findUnique({ where: { key: "platform_split_enabled" } });
      const audits = await prisma.adminAuditLog.findMany({
        where: {
          entityId: "platform_split_enabled",
          action: "setting.update",
          actorId: actor.actorId,
          createdAt: { gte: marker },
        },
        orderBy: { createdAt: "asc" },
      });
      const audit = audits[0];
      const cacheAbsent = (await redis.get(`${REDIS_KEY_PREFIX_SETTING}platform_split_enabled`)) === null;
      const exactlyOne = audits.length === 1;
      const auditOk =
        exactlyOne &&
        audit !== undefined &&
        audit.entityType === "SystemSetting" &&
        audit.actorId === actor.actorId &&
        audit.actorEmail === actor.actorEmail &&
        audit.beforeJson === false &&
        audit.afterJson === true;
      const cfgverPlusOne = cfgverBefore !== null && cfgverAfter === cfgverBefore + 1;

      if (result.ok) touchedKeys.add("platform_split_enabled");

      const ok =
        setup.ok &&
        result.ok &&
        row !== null &&
        row.valueJson === true &&
        auditOk &&
        cacheAbsent &&
        cfgverPlusOne;
      record(
        ok,
        "(S7) happy bool: platform_split_enabled false->true (one audit, before=false after=true, cache gone, cfgver+1)",
        `setup=${setup.ok} result=${result.ok} row=${JSON.stringify(row?.valueJson)} auditCount=${audits.length} before=${JSON.stringify(audit?.beforeJson)} after=${JSON.stringify(audit?.afterJson)} cacheAbsent=${cacheAbsent} cfgver=${cfgverBefore === null ? "null" : cfgverBefore}->${cfgverAfter === null ? "null" : cfgverAfter}`,
      );
    }

    // ------------------------------------------------------------------ S8: happy string
    {
      const result = await updateSetting(actor, "thankyou_html", "<p>x</p>");
      const row = await prisma.systemSetting.findUnique({ where: { key: "thankyou_html" } });
      if (result.ok) touchedKeys.add("thankyou_html");
      record(
        result.ok && row !== null && row.valueJson === "<p>x</p>",
        '(S8) happy string: thankyou_html="<p>x</p>"',
        `result=${reasonOf(result)} row=${JSON.stringify(row?.valueJson)}`,
      );
    }

    // ------------------------------------------------------------------ S9: happy int
    {
      const result = await updateSetting(actor, "interstitial_delay_ms", 2500);
      const row = await prisma.systemSetting.findUnique({ where: { key: "interstitial_delay_ms" } });
      if (result.ok) touchedKeys.add("interstitial_delay_ms");
      record(
        result.ok === true && row !== null && row.valueJson === 2500,
        "(S9) happy int: interstitial_delay_ms=2500",
        `result=${reasonOf(result)} row=${JSON.stringify(row?.valueJson)}`,
      );
    }

    // ------------------------------------------------------------------ S10: happy enum
    {
      const result = await updateSetting(actor, "geo_routing_mode", "STRICT_LOCAL");
      const row = await prisma.systemSetting.findUnique({ where: { key: "geo_routing_mode" } });
      if (result.ok) touchedKeys.add("geo_routing_mode");
      record(
        result.ok === true && row !== null && row.valueJson === "STRICT_LOCAL",
        '(S10) happy enum: geo_routing_mode="STRICT_LOCAL"',
        `result=${reasonOf(result)} row=${JSON.stringify(row?.valueJson)}`,
      );
    }

    // ------------------------------------------------------------------ S11: global_fallback_url special
    {
      const https = await updateSetting(actor, "global_fallback_url", "https://example.com/a");
      const empty = await updateSetting(actor, "global_fallback_url", "");
      if (https.ok || empty.ok) touchedKeys.add("global_fallback_url");
      record(
        https.ok === true && empty.ok === true,
        '(S11) special: global_fallback_url="https://example.com/a" ok and "" (no fallback) ok',
        `https=${reasonOf(https)} empty=${reasonOf(empty)}`,
      );
    }

    // ------------------------------------------------------------------ S12: setSafeMode(true, 1_800_000_000)
    {
      const cfgverBefore = await readCfgver(redis);
      const result = await setSafeMode(actor, true, 1_800_000_000);
      const cfgverAfter = await readCfgver(redis);
      if (result.ok) {
        touchedKeys.add("safe_mode_enabled");
        touchedKeys.add("safe_mode_until");
      }
      const enabledRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_enabled" } });
      const untilRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_until" } });
      const cacheEnabledAbsent = (await redis.get(`${REDIS_KEY_PREFIX_SETTING}safe_mode_enabled`)) === null;
      const cacheUntilAbsent = (await redis.get(`${REDIS_KEY_PREFIX_SETTING}safe_mode_until`)) === null;

      const windowAudits = await prisma.adminAuditLog.findMany({
        where: {
          entityId: { in: ["safe_mode_enabled", "safe_mode_until"] },
          action: "setting.update",
          actorId: actor.actorId,
        },
      });
      const distinctEntities = new Set(windowAudits.map((a) => a.entityId));
      const cfgverPlusTwo = cfgverBefore !== null && cfgverAfter === cfgverBefore + 2;
      const ok =
        result.ok === true &&
        enabledRow !== null &&
        enabledRow.valueJson === true &&
        untilRow !== null &&
        untilRow.valueJson === 1_800_000_000 &&
        distinctEntities.size === 2 &&
        cacheEnabledAbsent &&
        cacheUntilAbsent &&
        cfgverPlusTwo;
      record(
        ok,
        "(S12) setSafeMode(true,1_800_000_000): both rows, two audit, both cache gone, cfgver+2",
        `result=${reasonOf(result)} enabled=${JSON.stringify(enabledRow?.valueJson)} until=${JSON.stringify(untilRow?.valueJson)} auditEntities=${distinctEntities.size} cacheEnabledAbsent=${cacheEnabledAbsent} cacheUntilAbsent=${cacheUntilAbsent} cfgver=${cfgverBefore === null ? "null" : cfgverBefore}->${cfgverAfter === null ? "null" : cfgverAfter}`,
      );
    }

    // ------------------------------------------------------------------ S13: static auth-gate
    {
      let source = "";
      try {
        source = await readSource("src/app/(admin)/admin/_actions/settings.ts");
      } catch {
        source = "";
      }
      const actionNames = ["settingUpdateAction", "safeModeToggleAction"];
      const parts: string[] = [];
      let staticOk = source.length > 0;
      for (const name of actionNames) {
        const start = source.indexOf(`export async function ${name}`);
        const end = source.indexOf("export async function", start + 1);
        const body = start === -1 ? "" : source.slice(start, end === -1 ? source.length : end);
        const gateIdx = body.indexOf('await assertAdmin("setting.write")');
        const tryIdx = body.indexOf("try {");
        const ok = start !== -1 && gateIdx !== -1 && tryIdx !== -1 && gateIdx < tryIdx;
        if (!ok) staticOk = false;
        parts.push(`${name}:${ok}`);
      }
      record(
        staticOk,
        "(S13) static auth-gate: await assertAdmin(\"setting.write\") before first try in each action",
        `actionsLoadOk=${actionsLoadOk} sourceLen=${source.length} ${parts.join(" ")}`,
      );
    }

    // ------------------------------------------------------------------ S14: setSafeMode(false, 123)
    {
      const result = await setSafeMode(actor, false, 123);
      if (result.ok) {
        touchedKeys.add("safe_mode_enabled");
        touchedKeys.add("safe_mode_until");
      }
      const enabledRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_enabled" } });
      const untilRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_until" } });
      record(
        result.ok === true &&
          enabledRow !== null &&
          enabledRow.valueJson === false &&
          untilRow !== null &&
          untilRow.valueJson === 0,
        "(S14) setSafeMode(false,123) -> safe_mode_enabled=false, safe_mode_until=0",
        `result=${reasonOf(result)} enabled=${JSON.stringify(enabledRow?.valueJson)} until=${JSON.stringify(untilRow?.valueJson)}`,
      );
    }

    // ------------------------------------------------------------------ S15: setSafeMode(true, 0) valid (manual)
    {
      const result = await setSafeMode(actor, true, 0);
      if (result.ok) {
        touchedKeys.add("safe_mode_enabled");
        touchedKeys.add("safe_mode_until");
      }
      const untilRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_until" } });
      record(
        result.ok === true && untilRow !== null && untilRow.valueJson === 0,
        "(S15) setSafeMode(true,0) valid (manual toggle only, until=0)",
        `result=${reasonOf(result)} until=${JSON.stringify(untilRow?.valueJson)}`,
      );
    }

    // ------------------------------------------------------------------ S16/S17: setSafeMode invalid until
    async function safeModeInvalidCheck(id: string, untilEpochSeconds: number): Promise<void> {
      const before = await captureResidue(prisma, redis);
      const result = await setSafeMode(actor, true, untilEpochSeconds);
      const after = await captureResidue(prisma, redis);
      const ok =
        result.ok === false && result.reason === "INVALID_VALUE" && residuesEqual(before, after);
      record(
        ok,
        `(${id}) setSafeMode(true,${untilEpochSeconds}) -> INVALID_VALUE, zero residue`,
        `reason=${reasonOf(result)} before=[${fmtResidue(before)}] after=[${fmtResidue(after)}]`,
      );
    }

    await safeModeInvalidCheck("S16", -1);
    await safeModeInvalidCheck("S17", 3_000_000_000);

    // ------------------------------------------------------------------ S17b: non-boolean enabled
    // The Server Action's `enabled: boolean` is erased at runtime; a malformed client could send
    // "false" (truthy) or 1. Persisting that would leave the read side rejecting the stored value
    // (fallback = false) while the audit row claims ON — Safe Mode silently off. Must reject.
    {
      const before = await captureResidue(prisma, redis);
      const asString = await setSafeMode(actor, "false" as unknown as boolean, 0);
      const asNumber = await setSafeMode(actor, 1 as unknown as boolean, 0);
      const after = await captureResidue(prisma, redis);
      const ok =
        asString.ok === false &&
        asString.reason === "INVALID_VALUE" &&
        asNumber.ok === false &&
        asNumber.reason === "INVALID_VALUE" &&
        residuesEqual(before, after);
      record(
        ok,
        '(S17b) setSafeMode(\"false\"/1 as boolean) -> INVALID_VALUE, zero residue',
        `str=${reasonOf(asString)} num=${reasonOf(asNumber)} before=[${fmtResidue(before)}] after=[${fmtResidue(after)}]`,
      );
    }

    // ------------------------------------------------------------------ S18: self-detect positive control
    {
      const cfgverBefore = await readCfgver(redis);
      const det = await updateSetting(actor, "interstitial_copy", "detect-me");
      const cfgverAfter = await readCfgver(redis);
      if (det.ok) touchedKeys.add("interstitial_copy");
      const auditExists = await prisma.adminAuditLog.findFirst({
        where: {
          entityId: "interstitial_copy",
          action: "setting.update",
          actorId: actor.actorId,
          createdAt: { gte: probeStart },
        },
      });
      const cacheAbsent = (await redis.get(`${REDIS_KEY_PREFIX_SETTING}interstitial_copy`)) === null;
      const cfgverPlusOne = cfgverBefore !== null && cfgverAfter === cfgverBefore + 1;
      record(
        det.ok === true && auditExists !== null && cacheAbsent && cfgverPlusOne,
        "(S18) SELF-DETECT: intentional write leaves visible residue (audit row, cfgver+1, cache gone)",
        `result=${reasonOf(det)} audit=${auditExists !== null} cacheAbsent=${cacheAbsent} cfgver=${cfgverBefore === null ? "null" : cfgverBefore}->${cfgverAfter === null ? "null" : cfgverAfter}`,
      );
    }
  } catch (error: unknown) {
    record(false, "gate threw", errMsg(error));
  } finally {
    // ---------------------------------------------------------------- SELF-RESTORE
    try {
      await prisma.adminAuditLog.deleteMany({
        where: { actorId: actor.actorId, createdAt: { gte: probeStart } },
      });
    } catch (error: unknown) {
      console.log(`RESTORE audit delete failed: ${errMsg(error)}`);
    }

    try {
      const touched = [...touchedKeys];
      await prisma.$transaction(async (tx) => {
        for (const key of touched) {
          const snap = sysSnapshot.get(key);
          if (snap === undefined) {
            await tx.systemSetting.deleteMany({ where: { key } });
          } else {
            await tx.systemSetting.upsert({
              where: { key },
              create: {
                key,
                valueJson: snap.valueJson as object,
                updatedById: snap.updatedById,
                updatedAt: snap.updatedAt,
              },
              update: {
                valueJson: snap.valueJson as object,
                updatedById: snap.updatedById,
                updatedAt: snap.updatedAt,
              },
            });
          }
        }
      });
    } catch (error: unknown) {
      console.log(`RESTORE systemSettings failed: ${errMsg(error)}`);
    }

    try {
      for (const key of await scanSettingsKeys(redis)) {
        if (!redisSnapshot.settings.has(key)) {
          await redis.del(key);
        }
      }
      for (const [key, state] of redisSnapshot.settings) {
        if (state.value !== null) {
          await redis.set(key, state.value, "KEEPTTL");
        }
      }
      if (redisSnapshot.cfgver === null) {
        await redis.del(CFGVER_KEY);
      } else {
        await redis.set(CFGVER_KEY, String(redisSnapshot.cfgver));
      }
    } catch (error: unknown) {
      console.log(`RESTORE redis failed: ${errMsg(error)}`);
    }

    // ---------------------------------------------------------------- S19: final residue
    let finalOk = false;
    let measured = "error";
    try {
      const currentSys = await snapshotSystemSettings(prisma);
      const sysEqual = sysMapsEqual(currentSys, sysSnapshot);
      const auditCount = await prisma.adminAuditLog.count();
      const auditEqual = auditCount === auditSnapshot;
      const cfgverNow = await readCfgver(redis);
      const cfgverEqual = cfgverNow === redisSnapshot.cfgver;
      const currentKeys = await scanSettingsKeys(redis);
      const snapshotKeys = [...redisSnapshot.settings.keys()].sort();
      const keyspaceEqual = jsonEqual(currentKeys, snapshotKeys);
      let valuesEqual = true;
      for (const [key, state] of redisSnapshot.settings) {
        const cur = await redis.get(key);
        if (cur !== state.value) {
          valuesEqual = false;
          break;
        }
      }
      finalOk = sysEqual && auditEqual && cfgverEqual && keyspaceEqual && valuesEqual;
      measured = `sysEqual=${sysEqual} sysRows=${currentSys.size}/${sysSnapshot.size} audit=${auditCount}/${auditSnapshot} cfgver=${cfgverNow === null ? "null" : cfgverNow}/${redisSnapshot.cfgver === null ? "null" : redisSnapshot.cfgver} keyspaceEqual=${keyspaceEqual} valuesEqual=${valuesEqual} keys=[${currentKeys.join(",")}]`;
    } catch (error: unknown) {
      measured = `error: ${errMsg(error)}`;
    }
    record(
      finalOk,
      "(S19) final residue: SystemSetting + audit count + cfgver + settings keyspace back to snapshot",
      measured,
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
  record(false, "gate threw", errMsg(error));
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
  await disconnectPrisma();
  await disconnectRedis();
});
