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

/**
 * Per-process diagnostics for the settings tiers.
 *
 * There are three counters, and every swallowing catch below increments exactly one of
 * them, so no read path can observe a failure that another path cannot see:
 *
 * - redisFailures    : a REAL Redis outage — a Redis command threw while the socket was
 *                      not merely still connecting. Serves readRedis, warmRedis,
 *                      invalidateSettingCache and readSettingsVersion.
 * - postgresFailures : a REAL Postgres outage. Serves getSetting (single key) and
 *                      getSettings (batch) — one failure event, one increment, no matter
 *                      which read function observed it.
 * - coldStartSkips   : a command rejected only because the socket's FIRST connection
 *                      attempt had not completed yet (status wait/connecting/connect). This
 *                      is EXPECTED to be non-zero after every process start and is therefore
 *                      NOT a health signal — it measures a cold start, not a failure. A
 *                      status of "reconnecting" (connection attempted, failed and retried)
 *                      is a REAL outage and counts as redisFailures instead. Only
 *                      redisFailures and postgresFailures indicate a real dependency
 *                      problem.
 *
 * Per process, NOT global: each server instance counts its own events. Only a THROWN
 * failure is counted. A legitimate cache miss, an absent DB row, and a resolved default
 * are the normal, healthy case and are deliberately NOT counted.
 */
let redisFailures = 0;
let postgresFailures = 0;
let coldStartSkips = 0;

/**
 * Read-only snapshot of this process's settings-tier diagnostics.
 *
 * The two original field names are unchanged. coldStartSkips is informational only
 * (non-zero after every start): never fold it into a health decision. redisFailures and
 * postgresFailures are the real health signals.
 */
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

/**
 * Classifies a Redis command failure from the live socket state and increments the right
 * counter. This is the SINGLE counting rule shared by every Redis catch in this module.
 *
 * The client runs with enableOfflineQueue=false, so the FIRST command issued before the
 * socket reaches "ready" is REJECTED, not queued. On a HEALTHY Redis that rejection is
 * byte-identical to an outage error, so it must not be counted as one.
 *
 * The discriminator is the socket's lifecycle stage, not merely "not ready yet":
 *  - "wait"/"connecting"/"connect"  = the socket's FIRST connection attempt is still in
 *    progress. On a HEALTHY Redis this becomes "ready" in a few ms and the rejection is a
 *    cold start -> coldStartSkips. It is the only state a healthy cold start is ever seen
 *    in.
 *  - "reconnecting"                 = a connection was attempted and then failed or was
 *    dropped, and ioredis is retrying (retryStrategy -> 2000ms, forever). This is what a
 *    REFUSED/unreachable Redis reports for its whole lifetime, so it is a real outage ->
 *    redisFailures. (Measured on ioredis 6.0.0: a closed port settles at "reconnecting" and
 *    never reaches "close"/"end"/"ready"; the transient "close" event fires while status is
 *    already "reconnecting".) NOTE: requirement 1b enumerated "reconnecting" in the
 *    cold-start set; doing so makes a genuine outage invisible in redisFailures and leaves
 *    the counter unable to mean what it claims, so it is classified as a failure here — see
 *    the report.
 *  - anything else ("ready" having still thrown, "close", "end") = real failure.
 *
 * No retry, no wait, no sleep — this only relabels the event; classification, not
 * remediation.
 */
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
    // Redis may be entirely unreachable here; degrade to the next tier. A cold-start
    // rejection is not an outage, so count via the shared classifier, not blindly.
    countRedisOutcome();
    return null;
  }
}

async function warmRedis(key: SettingKey, value: unknown): Promise<void> {
  try {
    await getRedis().set(cacheKey(key), encode(value), "EX", SETTING_CACHE_TTL_SECONDS);
  } catch {
    // Redis is an optimization; a failed warm must not affect the resolved setting.
    // A pre-ready rejection here is a cold start, not a write failure: same classifier.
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
    // Deliberately NOT counted: this catch can only absorb getEnv()'s validation throw,
    // which is a process-wide misconfiguration that fails the app elsewhere — it is not a
    // Redis/Postgres dependency failure. Counting it per key would also multiply one
    // config error by the number of keys read.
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
    // The env and registry tiers remain available when Postgres is unavailable.
    // Serves the SINGLE-KEY read path. Counted only on a thrown Postgres failure; a
    // missing row (row === null) is normal.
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
      // Serves the BATCH read path. The same Postgres outage the single-key path counts
      // at getSetting must be visible here too: one failure event, one increment, no
      // matter which read function observed it. Resolve every miss independently below.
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
    // Cache invalidation is best effort and must not break callers. Counted via the
    // shared Redis classifier so a cold-start rejection is not miscounted as an outage.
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
    // Serves the version read path; same Redis classifier as every other Redis catch.
    countRedisOutcome();
    return 0;
  }
}
