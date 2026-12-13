import "server-only";

import { REDIS_KEY_PREFIX_SETTING, REDIS_KEY_VERSION_COUNTER } from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";
import {
  SETTING_REGISTRY,
  type SettingKey,
  type SettingValue,
  parseCached,
  parseStored,
  settingDefault,
} from "@/lib/settings/registry";

const SETTING_CACHE_TTL_SECONDS = 10;

let redisFailures = 0;
let postgresFailures = 0;
let coldStartSkips = 0;

export function getSettingsDiagnostics(): {
  readonly redisFailures: number;
  readonly postgresFailures: number;
  readonly coldStartSkips: number;
} {
  return { redisFailures, postgresFailures, coldStartSkips };
}

type ResolvedSettings<K extends SettingKey> = { [P in K]: SettingValue<P> };

function cacheKey(key: SettingKey): string {
  return `${REDIS_KEY_PREFIX_SETTING}${key}`;
}

function encode(value: unknown): string {
  return JSON.stringify(value);
}

function countRedisOutcome(): void {
  const status = getRedis().status;
  if (status === "wait" || status === "connecting" || status === "connect") {
    coldStartSkips += 1;
  } else {
    redisFailures += 1;
  }
}

async function readRedis<K extends SettingKey>(key: K): Promise<SettingValue<K> | null> {
  try {
    return parseCached(key, await getRedis().get(cacheKey(key)));
  } catch {
    countRedisOutcome();
    return null;
  }
}

async function warmRedis(key: SettingKey, value: unknown): Promise<void> {
  try {
    await getRedis().set(cacheKey(key), encode(value), "EX", SETTING_CACHE_TTL_SECONDS);
  } catch {
    countRedisOutcome();
  }
}

async function readEnv<K extends SettingKey>(key: K): Promise<SettingValue<K> | null> {
  const entry = SETTING_REGISTRY[key];
  if (!("envKey" in entry)) {
    return null;
  }

  try {
    const env = getEnv();
    return parseStored(key, env[entry.envKey]);
  } catch {
    return null;
  }
}

export async function getSetting<K extends SettingKey>(key: K): Promise<SettingValue<K>> {
  const fromRedis = await readRedis(key);
  if (fromRedis !== null) {
    return fromRedis;
  }

  try {
    const row = await getPrisma().systemSetting.findUnique({ where: { key } });
    const fromDb = row === null ? null : parseStored(key, row.valueJson);
    if (fromDb !== null) {
      await warmRedis(key, fromDb);
      return fromDb;
    }
  } catch {
    postgresFailures += 1;
  }

  const fromEnv = await readEnv(key);
  if (fromEnv !== null) {
    await warmRedis(key, fromEnv);
    return fromEnv;
  }

  return settingDefault(key);
}

export async function getSettings<K extends SettingKey>(
  keys: readonly K[],
): Promise<ResolvedSettings<K>> {
  const uniqueKeys = Array.from(new Set(keys));
  const result: Partial<ResolvedSettings<K>> = {};
  const misses: K[] = [];

  await Promise.all(
    uniqueKeys.map(async (key) => {
      const fromRedis = await readRedis(key);
      if (fromRedis !== null) {
        result[key] = fromRedis;
      } else {
        misses.push(key);
      }
    }),
  );

  const rows = new Map<string, unknown>();
  if (misses.length > 0) {
    try {
      const dbRows = await getPrisma().systemSetting.findMany({
        where: { key: { in: misses } },
      });
      for (const row of dbRows) {
        rows.set(row.key, row.valueJson);
      }
    } catch {
      postgresFailures += 1;
    }
  }

  await Promise.all(
    misses.map(async (key) => {
      const fromDb = parseStored(key, rows.get(key));
      if (fromDb !== null) {
        result[key] = fromDb;
        await warmRedis(key, fromDb);
        return;
      }

      const fromEnv = await readEnv(key);
      if (fromEnv !== null) {
        result[key] = fromEnv;
        await warmRedis(key, fromEnv);
        return;
      }

      result[key] = settingDefault(key);
    }),
  );

  return result as ResolvedSettings<K>;
}

export async function invalidateSettingCache(key: SettingKey): Promise<void> {
  try {
    const redis = getRedis();
    await redis.del(cacheKey(key));
    await redis.incr(REDIS_KEY_VERSION_COUNTER);
  } catch {
    countRedisOutcome();
  }
}

export async function readSettingsVersion(): Promise<number> {
  try {
    const raw = await getRedis().get(REDIS_KEY_VERSION_COUNTER);
    if (raw === null) {
      return 0;
    }
    const value = Number.parseInt(raw, 10);
    return Number.isSafeInteger(value) && value >= 0 ? value : 0;
  } catch {
    countRedisOutcome();
    return 0;
  }
}
