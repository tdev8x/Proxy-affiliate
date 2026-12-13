// A6c gate — the PlatformProfile admin UI write path: the service layer (validate provider +
// value -> findUnique -> update -> best-effort audit) plus the two Server Actions' static auth
// gate and the page/panel static contract, proven headlessly with full snapshot/restore.
//
// DB-backed: it imports the real service and exercises enable/disable/weight writes, then
// restores every PlatformProfile row EXACTLY (including updatedAt, via raw SQL so @updatedAt
// does not restamp) and deletes only its own audit rows in the finally. Redis is only leveraged
// for its DBSIZE census; the write path never touches the settings cache.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.
//
// Run: npx tsx --conditions=react-server log/_probe_a6c_platforms.ts

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ProviderType } from "@prisma/client";

import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { getRedis, disconnectRedis } from "@/lib/db/redis";
import {
  PLATFORM_PROVIDER_ORDER,
  listPlatformProfiles,
  setPlatformEnabled,
  setPlatformWeight,
  type PlatformProvider,
  type PlatformWriteResult,
} from "@/lib/admin/platforms";
import type { SettingActor } from "@/lib/admin/settings";
import { SETTING_KEYS } from "@/lib/settings/registry";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

type RedisClient = ReturnType<typeof getRedis>;
type PrismaClient = ReturnType<typeof getPrisma>;

type ProfileRow = {
  readonly provider: string;
  readonly isEnabled: boolean;
  readonly trafficWeight: number;
  readonly utmTemplate: string | null;
  readonly brandColor: string | null;
  readonly interstitialCopy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

type RedisEntry = { readonly value: string | null; readonly ttl: number };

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

function reasonOf(result: PlatformWriteResult): string {
  return result.ok ? "ok" : result.reason;
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

// Removes block and line comments so an identifier that appears only in prose does not count as
// a code reference (copied from _probe_a6b2_form.ts).
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

// Mirror of the service's private isValidWeight, used only for the P14 self-detect control so the
// harness proves it can distinguish a rejected value (-1) from an accepted one (500).
function isValidWeight(value: unknown): boolean {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10_000;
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

async function scanAllKeys(redis: RedisClient): Promise<string[]> {
  const keys: string[] = [];
  let cursor = "0";
  do {
    const [next, batch] = await redis.scan(cursor, "MATCH", "*", "COUNT", 100);
    cursor = next;
    for (const key of batch) keys.push(key);
  } while (cursor !== "0");
  return keys.sort();
}

async function snapshotProfiles(prisma: PrismaClient): Promise<ProfileRow[]> {
  const rows = await prisma.platformProfile.findMany();
  return rows
    .map((row) => ({
      provider: row.provider,
      isEnabled: row.isEnabled,
      trafficWeight: row.trafficWeight,
      utmTemplate: row.utmTemplate,
      brandColor: row.brandColor,
      interstitialCopy: row.interstitialCopy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }))
    .sort((a, b) => (a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : 0));
}

function profilesEqual(a: readonly ProfileRow[], b: readonly ProfileRow[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x === undefined || y === undefined) return false;
    if (x.provider !== y.provider) return false;
    if (x.isEnabled !== y.isEnabled) return false;
    if (x.trafficWeight !== y.trafficWeight) return false;
    if (x.utmTemplate !== y.utmTemplate) return false;
    if (x.brandColor !== y.brandColor) return false;
    if (x.interstitialCopy !== y.interstitialCopy) return false;
    if (x.createdAt.getTime() !== y.createdAt.getTime()) return false;
    if (x.updatedAt.getTime() !== y.updatedAt.getTime()) return false;
  }
  return true;
}

// A compact fingerprint of everything a rejected write must NOT change.
async function captureState(prisma: PrismaClient): Promise<string> {
  const rows = await prisma.platformProfile.findMany({
    orderBy: { provider: "asc" },
    select: { provider: true, isEnabled: true, trafficWeight: true, updatedAt: true },
  });
  const split = await prisma.systemSetting.findUnique({
    where: { key: "platform_split_enabled" },
    select: { valueJson: true },
  });
  const audit = await prisma.adminAuditLog.count();
  return JSON.stringify({
    rows: rows.map((row) => ({
      p: row.provider,
      e: row.isEnabled,
      w: row.trafficWeight,
      u: row.updatedAt.getTime(),
    })),
    split: split?.valueJson ?? null,
    audit,
  });
}

async function readProfile(
  prisma: PrismaClient,
  provider: string,
): Promise<{ isEnabled: boolean; trafficWeight: number } | null> {
  const row = await prisma.platformProfile.findUnique({
    where: { provider: provider as PlatformProvider },
    select: { isEnabled: true, trafficWeight: true },
  });
  return row === null ? null : { isEnabled: row.isEnabled, trafficWeight: row.trafficWeight };
}
async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitForRedisReady(redis);

  // A REAL existing admin — never fabricate a uid.
  const admin = await prisma.adminUser.findFirst();
  if (admin === null) {
    record(false, "(PRECOND) a real AdminUser row exists to resolve a non-fabricated actor", "adminRow=absent");
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    process.exitCode = 1;
    await disconnectPrisma();
    await disconnectRedis();
    return;
  }

  const actor: SettingActor = { actorId: admin.id, actorEmail: admin.email };

  // D66 lesson: audit rows get their createdAt from Postgres now(), NOT from Node. The cleanup
  // marker must come from the SAME clock with a safety margin.
  const dbRows = await prisma.$queryRaw<{ db_now: Date }[]>`SELECT CURRENT_TIMESTAMP AS db_now`;
  const dbNow = dbRows[0]?.db_now;
  if (!(dbNow instanceof Date)) {
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    await disconnectPrisma();
    await disconnectRedis();
    return;
  }
  const probeStart = new Date(dbNow.getTime() - 2_000);

  // P0 — the marker above is only trustworthy while host and database clocks agree. When they
  // drift (measured: dev host was +7h ahead of the Postgres container) the cleanup window is
  // wrong in both directions, so surface the skew instead of silently relying on it.
  const hostClock = new Date();
  const skewSeconds = Math.round((hostClock.getTime() - dbNow.getTime()) / 1000);
  record(
    Math.abs(skewSeconds) < 60,
    "(P0) Postgres and Node clocks agree within 60s (cleanup marker valid)",
    `db=${dbNow.toISOString()} host=${hostClock.toISOString()} skewSeconds=${skewSeconds}`,
  );

  // ------------------------------------------------------------------ baseline snapshot
  const profilesSnapshot = await snapshotProfiles(prisma);
  const splitRow = await prisma.systemSetting.findUnique({
    where: { key: "platform_split_enabled" },
    select: { valueJson: true, updatedById: true },
  });
  const auditSnapshot = await prisma.adminAuditLog.count();

  const redisEntries = new Map<string, RedisEntry>();
  for (const key of await scanAllKeys(redis)) {
    redisEntries.set(key, { value: await redis.get(key), ttl: await redis.ttl(key) });
  }
  const dbsizeSnapshot = await redis.dbsize();

  try {
    // ------------------------------------------------------------------ P1:
    // PLATFORM_PROVIDER_ORDER equals the 4 ProviderType values, both directions, no dupes.
    {
      const enumValues = Object.values(ProviderType).sort();
      const orderCopy = [...PLATFORM_PROVIDER_ORDER];
      const sorted = [...orderCopy].sort();
      const sameSet =
        enumValues.length === orderCopy.length &&
        enumValues.every((value) => orderCopy.includes(value as PlatformProvider)) &&
        orderCopy.every((value) => (enumValues as string[]).includes(value));
      const noDupes = new Set(orderCopy).size === orderCopy.length;
      record(
        sameSet && noDupes && JSON.stringify(sorted) === JSON.stringify(enumValues),
        "(P1) PLATFORM_PROVIDER_ORDER === ProviderType values (both directions)",
        `order=[${orderCopy.join(",")}] enum=[${enumValues.join(",")}] sameSet=${sameSet} noDupes=${noDupes}`,
      );
    }

    // ------------------------------------------------------------------ P2:
    // listPlatformProfiles(): exact order, only the 4 view keys, updatedAt is an ISO string.
    {
      const views = await listPlatformProfiles();
      const orderOk = views.every((view, index) => view.provider === PLATFORM_PROVIDER_ORDER[index]);
      const keysOk = views.every((view) => {
        const keys = Object.keys(view).sort();
        return JSON.stringify(keys) === JSON.stringify(["isEnabled", "provider", "trafficWeight", "updatedAt"]);
      });
      const isoRe = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
      const isoOk = views.every((view) => typeof view.updatedAt === "string" && isoRe.test(view.updatedAt));
      record(
        views.length === profilesSnapshot.length && orderOk && keysOk && isoOk,
        "(P2) listPlatformProfiles: exact order, 4 keys, updatedAt ISO string",
        `count=${views.length}/${profilesSnapshot.length} orderOk=${orderOk} keysOk=${keysOk} isoOk=${isoOk}`,
      );
    }

    // ------------------------------------------------------------------ P3: baseline census
    {
      const campaign = await prisma.campaign.count();
      const affiliate = await prisma.affiliateLink.count();
      const audit = await prisma.adminAuditLog.count();
      const systemSetting = await prisma.systemSetting.count();
      const platform = await prisma.platformProfile.count();
      const dbsize = await redis.dbsize();
      const ok =
        campaign === 1 &&
        affiliate === 10 &&
        audit === 0 &&
        systemSetting === 15 &&
        platform === 4 &&
        dbsize === 1;
      record(
        ok,
        "(P3) baseline census: 1|10|0|15|4, DBSIZE=1",
        `campaign=${campaign} affiliate=${affiliate} audit=${audit} systemSetting=${systemSetting} platform=${platform} dbsize=${dbsize}`,
      );
    }

    // ------------------------------------------------------------------ P4: disable SHOPEE + audit
    {
      const result = await setPlatformEnabled(actor, "SHOPEE", false);
      const row = await readProfile(prisma, "SHOPEE");
      const audits = await prisma.adminAuditLog.findMany({
        where: {
          actorId: actor.actorId,
          entityType: "PlatformProfile",
          entityId: "SHOPEE",
          action: "platform.disable",
          createdAt: { gte: probeStart },
        },
        orderBy: { createdAt: "asc" },
      });
      const audit = audits[0];
      const beforeJson = audit?.beforeJson as { isEnabled?: boolean } | null | undefined;
      const afterJson = audit?.afterJson as { isEnabled?: boolean } | null | undefined;
      const ok =
        result.ok &&
        row !== null &&
        row.isEnabled === false &&
        audits.length === 1 &&
        audit !== undefined &&
        beforeJson?.isEnabled === true &&
        afterJson?.isEnabled === false;
      record(
        ok,
        "(P4) setPlatformEnabled(SHOPEE,false): DB false, 1 audit disable before=true after=false",
        `result=${reasonOf(result)} db=${JSON.stringify(row)} auditCount=${audits.length} before=${JSON.stringify(beforeJson)} after=${JSON.stringify(afterJson)}`,
      );
    }

    // ------------------------------------------------------------------ P5: re-enable SHOPEE
    {
      const result = await setPlatformEnabled(actor, "SHOPEE", true);
      const row = await readProfile(prisma, "SHOPEE");
      const audits = await prisma.adminAuditLog.findMany({
        where: {
          actorId: actor.actorId,
          entityType: "PlatformProfile",
          entityId: "SHOPEE",
          action: "platform.enable",
          createdAt: { gte: probeStart },
        },
      });
      const ok = result.ok && row !== null && row.isEnabled === true && audits.length === 1;
      record(
        ok,
        "(P5) setPlatformEnabled(SHOPEE,true): DB true, action=platform.enable",
        `result=${reasonOf(result)} db=${JSON.stringify(row)} enableAudit=${audits.length}`,
      );
    }

    // ------------------------------------------------------------------ P6: invalid provider, zero delta
    {
      const before = await captureState(prisma);
      const result = await setPlatformEnabled(actor, "FAKE" as PlatformProvider, true);
      const after = await captureState(prisma);
      const ok = !result.ok && result.reason === "INVALID_PROVIDER" && before === after;
      record(
        ok,
        '(P6) setPlatformEnabled("FAKE") -> INVALID_PROVIDER, zero delta',
        `reason=${reasonOf(result)} delta=${before === after}`,
      );
    }

    // ------------------------------------------------------------------ P7: runtime-typed enabled (D65 lock)
    {
      const before = await captureState(prisma);
      const asString = await setPlatformEnabled(actor, "SHOPEE", "false" as unknown as boolean);
      const asNumber = await setPlatformEnabled(actor, "SHOPEE", 1 as unknown as boolean);
      const after = await captureState(prisma);
      const ok =
        !asString.ok &&
        asString.reason === "INVALID_ENABLED" &&
        !asNumber.ok &&
        asNumber.reason === "INVALID_ENABLED" &&
        before === after;
      record(
        ok,
        'setPlatformEnabled("false"/1 as boolean) -> INVALID_ENABLED, zero delta',
        `str=${reasonOf(asString)} num=${reasonOf(asNumber)} delta=${before === after}`,
      );
    }

    // ------------------------------------------------------------------ P8: weight LAZADA 0 -> 500 + audit
    {
      const result = await setPlatformWeight(actor, "LAZADA", 500);
      const row = await readProfile(prisma, "LAZADA");
      const audits = await prisma.adminAuditLog.findMany({
        where: {
          actorId: actor.actorId,
          entityType: "PlatformProfile",
          entityId: "LAZADA",
          action: "platform.weight.update",
          createdAt: { gte: probeStart },
        },
        orderBy: { createdAt: "asc" },
      });
      const audit = audits[0];
      const beforeJson = audit?.beforeJson as { trafficWeight?: number } | null | undefined;
      const afterJson = audit?.afterJson as { trafficWeight?: number } | null | undefined;
      const ok =
        result.ok &&
        row !== null &&
        row.trafficWeight === 500 &&
        audits.length === 1 &&
        beforeJson?.trafficWeight === 0 &&
        afterJson?.trafficWeight === 500;
      record(
        ok,
        "(P8) setPlatformWeight(LAZADA,500): DB 500, 1 audit weight before=0 after=500",
        `result=${reasonOf(result)} db=${JSON.stringify(row)} auditCount=${audits.length} before=${JSON.stringify(beforeJson)} after=${JSON.stringify(afterJson)}`,
      );
    }

    // ------------------------------------------------------------------ P9: weight matrix
    {
      // Accepted bounds (real writes, restored in finally).
      const w0 = await setPlatformWeight(actor, "OTHER", 0);
      const w10000 = await setPlatformWeight(actor, "OTHER", 10_000);
      const acceptedOk = w0.ok && w10000.ok;

      // Rejected matrix — must leave the DB/audit fingerprint untouched.
      const before = await captureState(prisma);
      const rMinus1 = await setPlatformWeight(actor, "TIKTOK_SHOP", -1);
      const rOver = await setPlatformWeight(actor, "TIKTOK_SHOP", 10_001);
      const rFloat = await setPlatformWeight(actor, "TIKTOK_SHOP", 1.5);
      const rString = await setPlatformWeight(actor, "TIKTOK_SHOP", "500" as unknown as number);
      const rNull = await setPlatformWeight(actor, "TIKTOK_SHOP", null as unknown as number);
      const after = await captureState(prisma);
      const rejects = [rMinus1, rOver, rFloat, rString, rNull];
      const allRejected = rejects.every((result) => !result.ok && result.reason === "INVALID_WEIGHT");
      const deltaZero = before === after;
      record(
        acceptedOk && allRejected && deltaZero,
        "(P9) weight matrix: 0/10000 accepted; -1/10001/1.5/\"500\"/null -> INVALID_WEIGHT, zero delta",
        `accepted=${acceptedOk} reasons=[${rejects.map(reasonOf).join(",")}] delta=${deltaZero}`,
      );
    }

    // ------------------------------------------------------------------ P10: invalid provider on weight
    {
      const result = await setPlatformWeight(actor, "FAKE" as PlatformProvider, 100);
      const ok = !result.ok && result.reason === "INVALID_PROVIDER";
      record(ok, '(P10) setPlatformWeight("FAKE",100) -> INVALID_PROVIDER', `reason=${reasonOf(result)}`);
    }

    // ------------------------------------------------------------------ P11: static action auth gate
    {
      let source = "";
      try {
        source = stripComments(readSource("src/app/(admin)/admin/_actions/platforms.ts"));
      } catch {
        source = "";
      }
      const actionNames = ["platformSetEnabledAction", "platformSetWeightAction"];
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
      const noDbImport = !source.includes("@/lib/db/");
      record(
        staticOk && noDbImport,
        '(P11) static: assertAdmin("setting.write") before try in both actions, no @/lib/db/ import',
        `${parts.join(" ")} noDbImport=${noDbImport} sourceLen=${source.length}`,
      );
    }

    // ------------------------------------------------------------------ P12: static page contract
    {
      let source = "";
      try {
        source = stripComments(readSource("src/app/(admin)/admin/settings/platforms/page.tsx"));
      } catch {
        source = "";
      }
      const hasDynamic = source.includes('export const dynamic = "force-dynamic"');
      const noAuth = !source.includes("assertAdmin") && !source.includes("cookies");
      const readsSplit = source.includes("platform_split_enabled");
      const otherKeys = SETTING_KEYS.filter((key) => key !== "platform_split_enabled");
      const readsOnlySplit = otherKeys.every((key) => !source.includes(key));
      const noActionImport = !source.includes("_actions");
      record(
        hasDynamic && noAuth && readsSplit && readsOnlySplit && noActionImport && source.length > 0,
        "(P12) static page: force-dynamic, no assertAdmin/cookies, only platform_split_enabled, no action import",
        `dynamic=${hasDynamic} noAuth=${noAuth} readsSplit=${readsSplit} readsOnlySplit=${readsOnlySplit} noActionImport=${noActionImport}`,
      );
    }

    // ------------------------------------------------------------------ P13: static panel contract
    {
      let source = "";
      try {
        source = stripComments(readSource("src/app/(admin)/admin/settings/platforms/PlatformsPanel.tsx"));
      } catch {
        source = "";
      }
      const hasUseClient = /^\s*["']use client["'];/.test(source);
      const noDangerousHtml = !source.includes("dangerouslySetInnerHTML");
      const noSettingUpdate = !source.includes("settingUpdateAction");
      const noDbImport = !source.includes("@/lib/db/");
      record(
        hasUseClient && noDangerousHtml && noSettingUpdate && noDbImport && source.length > 0,
        '(P13) static panel: "use client", no dangerouslySetInnerHTML, no settingUpdateAction, no @/lib/db/',
        `useClient=${hasUseClient} noDanger=${noDangerousHtml} noSettingUpdate=${noSettingUpdate} noDbImport=${noDbImport}`,
      );
    }

    // ------------------------------------------------------------------ P14: SELF-DETECT positive control
    {
      // The mirror predicate must reject -1 and accept 500; the REAL service must agree on -1
      // (and leave zero delta), proving P9-P10 are not vacuously passing.
      const predicateRejects = !isValidWeight(-1);
      const predicateAccepts = isValidWeight(500);
      const before = await captureState(prisma);
      const real = await setPlatformWeight(actor, "TIKTOK_SHOP", -1);
      const after = await captureState(prisma);
      const serviceRejects = !real.ok && real.reason === "INVALID_WEIGHT" && before === after;
      record(
        predicateRejects && predicateAccepts && serviceRejects,
        "(P14) SELF-DETECT: predicate rejects -1, accepts 500; real service rejects -1 with zero delta",
        `predicateRejects=${predicateRejects} predicateAccepts=${predicateAccepts} serviceRejects=${serviceRejects}`,
      );
    }
  } catch (error: unknown) {
    record(false, "gate threw", errMsg(error));
  } finally {
    // ---------------------------------------------------------------- SELF-RESTORE profiles
    // Raw SQL so @updatedAt does NOT restamp: the restored updatedAt must be byte-identical.
    try {
      // SCHEMA FACT: `createdAt`/`updatedAt` are `timestamp WITHOUT time zone`, not timestamptz.
      // Prisma stores and reads them as UTC wall-clock. Assigning a `timestamptz` (e.g. plain
      // to_timestamp(n)) to such a column first converts it into the session TimeZone
      // (Asia/Ho_Chi_Minh = +07), which shifted restored rows by +7h in a measured run.
      // `AT TIME ZONE 'UTC'` yields the UTC wall-clock explicitly, so the restore is identical
      // no matter what the session TZ or host TZ happens to be. A JS number parameter is passed
      // through verbatim (unlike a JS Date, which node-postgres serializes in the local zone).
      for (const row of profilesSnapshot) {
        const created = row.createdAt.getTime() / 1000;
        const updated = row.updatedAt.getTime() / 1000;
        await prisma.$executeRaw`
          UPDATE "PlatformProfile"
          SET "isEnabled" = ${row.isEnabled},
              "trafficWeight" = ${row.trafficWeight},
              "utmTemplate" = ${row.utmTemplate},
              "brandColor" = ${row.brandColor},
              "interstitialCopy" = ${row.interstitialCopy},
              "createdAt" = to_timestamp(${created}) AT TIME ZONE 'UTC',
              "updatedAt" = to_timestamp(${updated}) AT TIME ZONE 'UTC'
          WHERE "provider" = ${row.provider}::"ProviderType"
        `;
      }
    } catch (error: unknown) {
      console.log(`RESTORE profiles failed: ${errMsg(error)}`);
    }

    // ---------------------------------------------------------------- SELF-RESTORE audit rows
    try {
      await prisma.adminAuditLog.deleteMany({
        where: {
          actorId: actor.actorId,
          entityType: "PlatformProfile",
          createdAt: { gte: probeStart },
        },
      });
    } catch (error: unknown) {
      console.log(`RESTORE audit delete failed: ${errMsg(error)}`);
    }

    // ---------------------------------------------------------------- SELF-RESTORE split setting
    try {
      const current = await prisma.systemSetting.findUnique({
        where: { key: "platform_split_enabled" },
        select: { valueJson: true, updatedById: true },
      });
      const sameJson = JSON.stringify(current?.valueJson ?? null) === JSON.stringify(splitRow?.valueJson ?? null);
      const sameById = current?.updatedById === (splitRow?.updatedById ?? null);
      if (!sameJson || !sameById) {
        if (splitRow === null || splitRow === undefined) {
          await prisma.systemSetting.deleteMany({ where: { key: "platform_split_enabled" } });
        } else {
          await prisma.systemSetting.update({
            where: { key: "platform_split_enabled" },
            data: { valueJson: splitRow.valueJson as object, updatedById: splitRow.updatedById },
          });
        }
      }
    } catch (error: unknown) {
      console.log(`RESTORE split setting failed: ${errMsg(error)}`);
    }

    // ---------------------------------------------------------------- SELF-RESTORE redis
    try {
      for (const key of await scanAllKeys(redis)) {
        if (!redisEntries.has(key)) {
          await redis.del(key);
        }
      }
      for (const [key, entry] of redisEntries) {
        if (entry.value === null) continue;
        const exists = await redis.exists(key);
        if (!exists) {
          if (entry.ttl > 0) await redis.set(key, entry.value, "EX", entry.ttl);
          else await redis.set(key, entry.value);
        } else {
          await redis.set(key, entry.value, "KEEPTTL");
        }
      }
    } catch (error: unknown) {
      console.log(`RESTORE redis failed: ${errMsg(error)}`);
    }

    // ---------------------------------------------------------------- P15: final residue
    let finalOk = false;
    let measured = "error";
    try {
      const restored = await snapshotProfiles(prisma);
      const profilesRestored = profilesEqual(restored, profilesSnapshot);
      const campaign = await prisma.campaign.count();
      const affiliate = await prisma.affiliateLink.count();
      const audit = await prisma.adminAuditLog.count();
      const systemSetting = await prisma.systemSetting.count();
      const platform = await prisma.platformProfile.count();
      const dbsize = await redis.dbsize();
      const censusOk =
        campaign === 1 &&
        affiliate === 10 &&
        audit === auditSnapshot &&
        audit === 0 &&
        systemSetting === 15 &&
        platform === 4 &&
        dbsize === 1;
      finalOk = profilesRestored && censusOk;
      measured = `profilesRestored=${profilesRestored} census=${campaign}|${affiliate}|${audit}|${systemSetting}|${platform} dbsize=${dbsize} dbsizeSnapshot=${dbsizeSnapshot}`;
    } catch (error: unknown) {
      measured = `error: ${errMsg(error)}`;
    }
    record(
      finalOk,
      "(P15) final residue: 4 profile rows byte-identical (incl. updatedAt) + census 1|10|0|15|4 + DBSIZE=1",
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