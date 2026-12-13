import { Prisma } from "@prisma/client";

import { GET } from "@/app/r/[slug]/route";
import { ipRateLimitKeyPart } from "@/lib/anti-spam/context";
import {
  type CountableRejectReason,
  countReject,
  readRejectCount,
  readRejectCountsForDay,
  rejectCounterKey,
  utcDayKey,
} from "@/lib/anti-spam/reject-counter";
import { REDIS_KEY_PREFIX_RATE_IP_MIN, REDIS_KEY_PREFIX_SETTING } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import { invalidateSettingCache } from "@/lib/settings/read";

try {
  process.loadEnvFile();
} catch {
}

let total = 0;
let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

const REASONS: readonly CountableRejectReason[] = ["BOT_UA", "BOT_HEADERS", "RATE_LIMIT", "OUT_OF_WINDOW"];

const TEST_DAY = "2000-01-01";

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

function randomIp(): string {
  const block = Math.random() < 0.5 ? "203.0.113" : "198.51.100";
  return `${block}.${1 + Math.floor(Math.random() * 254)}`;
}

function browserHeaders(ip: string): Headers {
  return new Headers({
    "user-agent": BROWSER_UA,
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": ip,
  });
}

function emptyUaHeaders(ip: string): Headers {
  return new Headers({ "x-forwarded-for": ip });
}

function callRoute(headers: Headers, slug: string): Promise<Response> {
  return GET(new Request(`http://localhost:3000/r/${slug}`, { headers }), {
    params: Promise.resolve({ slug }),
  });
}

async function waitReady(redis: ReturnType<typeof getRedis>): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    redis.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

type Redis = ReturnType<typeof getRedis>;

type CounterSnapshot = { readonly key: string; readonly existed: boolean; readonly value: number | null };

async function snapshotCounters(redis: Redis, keys: readonly string[]): Promise<CounterSnapshot[]> {
  const values = await redis.mget(...keys);
  return keys.map((key, index) => {
    const raw = values[index] ?? null;
    return {
      key,
      existed: raw !== null,
      value: raw === null ? null : Number.parseInt(raw, 10),
    };
  });
}

async function restoreCounters(redis: Redis, snapshot: readonly CounterSnapshot[]): Promise<void> {
  for (const item of snapshot) {
    if (item.existed) {
      await redis.set(item.key, String(item.value ?? 0));
    } else {
      await redis.del(item.key);
    }
  }
}

async function countersMatch(redis: Redis, snapshot: readonly CounterSnapshot[]): Promise<boolean> {
  for (const item of snapshot) {
    const exists = (await redis.exists(item.key)) === 1;
    if (exists !== item.existed) {
      return false;
    }
    if (item.existed) {
      const raw = await redis.get(item.key);
      if (raw === null || Number.parseInt(raw, 10) !== item.value) {
        return false;
      }
    }
  }
  return true;
}

function describeCounters(snapshot: readonly CounterSnapshot[]): string {
  return snapshot
    .map((item) => `${item.key}=${item.existed ? String(item.value) : "absent"}`)
    .join(" ");
}

type SettingsSnapshot = ReadonlyMap<string, { readonly value: string; readonly ttlMs: number }>;

async function snapshotSettings(redis: Redis): Promise<SettingsSnapshot> {
  const keys = await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`);
  const snapshot = new Map<string, { value: string; ttlMs: number }>();
  for (const key of keys) {
    const value = await redis.get(key);
    if (value === null) {
      continue;
    }
    snapshot.set(key, { value, ttlMs: await redis.pttl(key) });
  }
  return snapshot;
}

async function restoreSettings(redis: Redis, snapshot: SettingsSnapshot): Promise<boolean> {
  const created = (await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`)).filter(
    (key) => !snapshot.has(key),
  );
  if (created.length > 0) {
    await redis.del(...created);
  }

  for (const [key, item] of snapshot) {
    const current = await redis.get(key);
    if (current === item.value) {
      continue;
    }
    if (item.ttlMs > 0) {
      await redis.set(key, item.value, "PX", item.ttlMs);
    } else {
      await redis.set(key, item.value);
    }
  }

  const after = await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`);
  if (after.length !== snapshot.size) {
    return false;
  }
  for (const key of after) {
    const item = snapshot.get(key);
    if (item === undefined || (await redis.get(key)) !== item.value) {
      return false;
    }
  }
  return true;
}

function breakRedisMethod(method: string): void {
  const client = getRedis() as unknown as Record<string, unknown>;
  Object.defineProperty(client, method, {
    value: (): never => {
      throw new Error(`probe-d55: injected redis failure on ${method}`);
    },
    configurable: true,
    writable: true,
  });
}

function restoreRedisMethod(method: string): void {
  const client = getRedis() as unknown as Record<string, unknown>;
  delete client[method];
}

async function readRateLimitMin(): Promise<number> {
  const row = await getPrisma().systemSetting.findUnique({ where: { key: "ip_rate_limit_min" } });
  return typeof row?.valueJson === "number" ? row.valueJson : 10;
}

async function main(): Promise<void> {
  const redis = getRedis();
  await waitReady(redis);
  const prisma = getPrisma();

  const today = utcDayKey(new Date());
  const todayKeys = REASONS.map((reason) => rejectCounterKey(reason, today));
  const testDayKeys = REASONS.map((reason) => rejectCounterKey(reason, TEST_DAY));
  const ipMinKeys: string[] = [];

  const todayBaseline = await snapshotCounters(redis, todayKeys);
  const settingsBaseline = await snapshotSettings(redis);

  const enabledRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_enabled" } });
  const enabledOriginal = enabledRow === null ? false : enabledRow.valueJson;
  const untilRow = await prisma.systemSetting.findUnique({ where: { key: "safe_mode_until" } });
  const untilOriginal = untilRow === null ? 0 : untilRow.valueJson;

  const setSafeMode = async (enabled: boolean, until: number): Promise<void> => {
    await prisma.systemSetting.update({ where: { key: "safe_mode_enabled" }, data: { valueJson: enabled } });
    await prisma.systemSetting.update({ where: { key: "safe_mode_until" }, data: { valueJson: until } });
    await invalidateSettingCache("safe_mode_enabled");
    await invalidateSettingCache("safe_mode_until");
  };

  const clickLogDeltas: { label: string; delta: number }[] = [];

  try {
    await setSafeMode(false, 0);

    {
      const before = utcDayKey(new Date("2026-11-18T23:59:59Z"));
      const after = utcDayKey(new Date("2026-11-19T00:00:00Z"));
      check(
        "(1) utcDayKey is UTC, not local",
        before === "2026-11-18" && after === "2026-11-19",
        `23:59:59Z=${before} 00:00:00Z=${after}`,
      );
    }

    {
      const key = rejectCounterKey("BOT_UA", "2026-11-18");
      check(
        "(2) rejectCounterKey exact lowercase format",
        key === "rl:rej:bot_ua:2026-11-18",
        `key=${key}`,
      );
    }

    {
      const at = new Date("2000-01-01T12:00:00Z");
      const ok1 = await countReject("BOT_UA", at);
      const ok2 = await countReject("BOT_UA", at);
      const ok3 = await countReject("BOT_UA", at);
      const value = await readRejectCount("BOT_UA", TEST_DAY);
      check(
        "(3) countReject x3 -> readRejectCount = 3",
        ok1 && ok2 && ok3 && value === 3,
        `ok=${ok1 && ok2 && ok3} value=${value}`,
      );
    }

    {
      const ttl = await redis.ttl(rejectCounterKey("BOT_UA", TEST_DAY));
      check("(4) counter TTL is -1 (no expiry)", ttl === -1, `TTL=${ttl}`);
    }

    {
      const counts = await readRejectCountsForDay(TEST_DAY);
      const shapeOk = REASONS.every((reason) => typeof counts[reason] === "number");
      check(
        "(5) readRejectCountsForDay: one counted reason non-zero, the rest 0",
        shapeOk &&
          counts.BOT_UA === 3 &&
          counts.BOT_HEADERS === 0 &&
          counts.RATE_LIMIT === 0 &&
          counts.OUT_OF_WINDOW === 0,
        `BOT_UA=${counts.BOT_UA} BOT_HEADERS=${counts.BOT_HEADERS} RATE_LIMIT=${counts.RATE_LIMIT} OUT_OF_WINDOW=${counts.OUT_OF_WINDOW}`,
      );
    }

    {
      breakRedisMethod("incr");
      let result = true;
      let threw = false;
      try {
        result = await countReject("BOT_UA", new Date());
      } catch {
        threw = true;
      } finally {
        restoreRedisMethod("incr");
      }
      check(
        "(6) countReject degrades to false (no throw) when Redis is down",
        !threw && result === false,
        `threw=${threw} result=${result}`,
      );
    }

    {
      breakRedisMethod("get");
      let value = -1;
      let threw = false;
      try {
        value = await readRejectCount("BOT_UA", TEST_DAY);
      } catch {
        threw = true;
      } finally {
        restoreRedisMethod("get");
      }
      check(
        "(7) readRejectCount degrades to 0 (no throw) when Redis is down",
        !threw && value === 0,
        `threw=${threw} value=${value}`,
      );
    }

    {
      const ip = randomIp();
      const botKey = rejectCounterKey("BOT_UA", today);
      const botBefore = Number.parseInt((await redis.get(botKey)) ?? "0", 10);
      const clickBefore = await prisma.clickLog.count();
      const res = await callRoute(emptyUaHeaders(ip), "probe-d55-gate");
      const botAfter = Number.parseInt((await redis.get(botKey)) ?? "0", 10);
      const clickAfter = await prisma.clickLog.count();
      clickLogDeltas.push({ label: "gate", delta: clickAfter - clickBefore });
      check(
        "(8) gate reject -> 503, rl:rej:bot_ua:<today> +1, 0 ClickLog",
        res.status === 503 && botAfter - botBefore === 1 && clickAfter === clickBefore,
        `status=${res.status} bot_ua=${botBefore}->${botAfter} clickLog=${clickBefore}->${clickAfter}`,
      );
    }

    {
      const ip = randomIp();
      const keyPart = ipRateLimitKeyPart(ip);
      const minKey = `${REDIS_KEY_PREFIX_RATE_IP_MIN}${keyPart}`;
      ipMinKeys.push(minKey);
      const limit = await readRateLimitMin();
      const rlKey = rejectCounterKey("RATE_LIMIT", today);
      const rlBefore = Number.parseInt((await redis.get(rlKey)) ?? "0", 10);
      const clickBefore = await prisma.clickLog.count();
      await redis.set(minKey, String(limit), "EX", 60);
      const res = await callRoute(browserHeaders(ip), "probe-d55-rate");
      const rlAfter = Number.parseInt((await redis.get(rlKey)) ?? "0", 10);
      const clickAfter = await prisma.clickLog.count();
      clickLogDeltas.push({ label: "rate-limit", delta: clickAfter - clickBefore });
      check(
        "(9) rate-limit reject -> 429, rl:rej:rate_limit:<today> +1, 0 ClickLog",
        res.status === 429 && rlAfter - rlBefore === 1 && clickAfter === clickBefore,
        `status=${res.status} rate_limit=${rlBefore}->${rlAfter} clickLog=${clickBefore}->${clickAfter}`,
      );
    }

    {
      await setSafeMode(true, 0);
      const before = await readRejectCountsForDay(today);
      const clickBefore = await prisma.clickLog.count();
      const res = await callRoute(browserHeaders(randomIp()), "probe-d55-safe");
      const after = await readRejectCountsForDay(today);
      const clickAfter = await prisma.clickLog.count();
      clickLogDeltas.push({ label: "safe-mode", delta: clickAfter - clickBefore });
      const unchanged = REASONS.every((reason) => before[reason] === after[reason]);
      await setSafeMode(false, 0);
      check(
        "(10) safe mode on -> 503, no counter moves, 0 ClickLog",
        res.status === 503 && unchanged && clickAfter === clickBefore,
        `status=${res.status} unchanged=${unchanged} before=${JSON.stringify(before)} after=${JSON.stringify(after)} clickLog=${clickBefore}->${clickAfter}`,
      );
    }

    {
      const ip = randomIp();
      const keyPart = ipRateLimitKeyPart(ip);
      const minKey = `${REDIS_KEY_PREFIX_RATE_IP_MIN}${keyPart}`;
      ipMinKeys.push(minKey);
      const limit = await readRateLimitMin();

      await redis.set(minKey, String(limit), "EX", 60);
      const control = await callRoute(browserHeaders(ip), "probe-d55-identical");
      const controlBody = await control.text();
      const controlStatus = control.status;

      await redis.set(minKey, String(limit), "EX", 60);
      breakRedisMethod("incr");
      let brokenBody = "";
      let brokenStatus = 0;
      try {
        const broken = await callRoute(browserHeaders(ip), "probe-d55-identical");
        brokenBody = await broken.text();
        brokenStatus = broken.status;
      } finally {
        restoreRedisMethod("incr");
      }

      check(
        "(11) RATE_LIMIT reject body byte-identical with the counter write broken",
        controlStatus === 429 &&
          brokenStatus === 429 &&
          controlBody.length > 0 &&
          controlBody === brokenBody,
        `controlStatus=${controlStatus} brokenStatus=${brokenStatus} bytes=${controlBody.length} identical=${controlBody === brokenBody}`,
      );
    }

    {
      const zero = clickLogDeltas.length === 3 && clickLogDeltas.every((d) => d.delta === 0);
      check(
        "(12) cases 8-10 wrote zero ClickLog rows",
        zero,
        clickLogDeltas.map((d) => `${d.label}=${d.delta}`).join(" "),
      );
    }
  } finally {
    try {
      await prisma.systemSetting.update({
        where: { key: "safe_mode_enabled" },
        data: { valueJson: enabledOriginal === null ? Prisma.JsonNull : enabledOriginal },
      });
      await prisma.systemSetting.update({
        where: { key: "safe_mode_until" },
        data: { valueJson: untilOriginal === null ? Prisma.JsonNull : untilOriginal },
      });
      await invalidateSettingCache("safe_mode_enabled");
      await invalidateSettingCache("safe_mode_until");
    } catch {
    }

    let countersRestored = false;
    let settingsRestored = false;
    try {
      await waitReady(redis);
      const ownKeys = [...testDayKeys, ...ipMinKeys];
      if (ownKeys.length > 0) {
        await redis.del(...ownKeys);
      }
      await restoreCounters(redis, todayBaseline);
      settingsRestored = await restoreSettings(redis, settingsBaseline);
      countersRestored = await countersMatch(redis, todayBaseline);
    } catch {
    }

    if (!countersRestored) {
      try {
        countersRestored = await countersMatch(redis, todayBaseline);
      } catch {
        countersRestored = false;
      }
    }
    check(
      "(13) (cleanup) today's reject counters restored, not destroyed",
      countersRestored,
      `baseline=[${describeCounters(todayBaseline)}]`,
    );

    {
      const scratchKey = "probe:d55:restore-selftest";
      let controlOk = false;
      let detail = "redis error";
      try {
        await redis.del(scratchKey);
        await redis.set(scratchKey, "11");
        const sentinel = await snapshotCounters(redis, [scratchKey]);
        await redis.set(scratchKey, "99");
        await restoreCounters(redis, sentinel);
        const after = await redis.get(scratchKey);
        await redis.del(scratchKey);
        const scratchRemoved = (await redis.exists(scratchKey)) === 0;
        controlOk = after === "11" && scratchRemoved;
        detail = `sentinel=11 afterRestore=${after ?? "null"} scratchRemoved=${scratchRemoved}`;
      } catch {
        controlOk = false;
        try {
          await redis.del(scratchKey);
        } catch {
        }
      }
      check(
        "(14) (cleanup) restore routine positive control: a sentinel 11 comes back",
        controlOk,
        detail,
      );
    }

    if (!settingsRestored) {
      try {
        settingsRestored = await restoreSettings(redis, settingsBaseline);
      } catch {
        settingsRestored = false;
      }
    }
    check(
      "(15) (cleanup) settings:* cache entries restored to the pre-run set",
      settingsRestored,
      `preRunKeys=${settingsBaseline.size}`,
    );

    console.log("");
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  }
}

main()
  .catch((error: unknown) => {
    failures += 1;
    console.log(`FAIL  probe threw: ${error instanceof Error ? error.message : String(error)}`);
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectRedis();
    await disconnectPrisma();
  });
