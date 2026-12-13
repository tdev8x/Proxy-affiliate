// Regression gate #D57/D58 — the three legacy probes must leave DB and Redis untouched.
//
// Run: npx tsx --conditions=react-server log/_probe_d5857_gate.ts
//
// Why this exists: the gate that "justifies commit VII" was itself dirtying the baseline it
// was meant to certify. `_probe_d55.ts` deleted today's real rl:rej:* counters (destroying
// real traffic), `_probe_d56.ts` leaked 5 VisitorSession rows + 19 Redis keys, and
// `_probe_claim_d2.ts` leaked 2 rl:ip:* keys. All three are fixed; this gate locks the fix
// in: it seeds a sentinel that looks exactly like real traffic, runs the three probes in
// sequence, and then proves (a) the sentinel survived, (b) the DB row counts are identical,
// (c) the Redis key set is identical, and (d) the comparator itself can go red — otherwise a
// comparator that never compares anything would still look green.
//
// Snapshot order (deliberate): the sentinel is seeded BEFORE the `before` snapshot. That way
// the Redis key-set comparison needs NO exception list — the sets must be equal, period — and
// the sentinel's value is checked separately by (1). The sentinel value found before the run
// is restored in the finally block, so the gate leaves DB/Redis exactly as it found them.
//
// This gate never DELs a key family it did not create: it only removes the sentinel (restored
// to its prior value) and the single bogus positive-control key it set itself.
import { spawnSync } from "node:child_process";

import { ipRateLimitKeyPart } from "@/lib/anti-spam/context";
import { rejectCounterKey, utcDayKey } from "@/lib/anti-spam/reject-counter";
import { REDIS_KEY_PREFIX_RATE_IP_DAY } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

type Redis = ReturnType<typeof getRedis>;

let total = 0;
let failures = 0;
function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

type DbCounts = {
  readonly clickLog: number;
  readonly visitorSession: number;
  readonly dailyStat: number;
  readonly campaign: number;
  readonly affiliateLink: number;
  readonly systemSetting: number;
};

async function snapshotDb(): Promise<DbCounts> {
  const prisma = getPrisma();
  return {
    clickLog: await prisma.clickLog.count(),
    visitorSession: await prisma.visitorSession.count(),
    dailyStat: await prisma.dailyStat.count(),
    campaign: await prisma.campaign.count(),
    affiliateLink: await prisma.affiliateLink.count(),
    systemSetting: await prisma.systemSetting.count(),
  };
}

type RedisEntry = { readonly type: string; readonly value: string; readonly ttl: number };
type RedisSnapshot = Map<string, RedisEntry>;

/**
 * Full key-space snapshot: every key with its TYPE, its value (all Redis types, so a
 * non-string leak cannot hide) and its TTL in seconds. Values are recorded for diagnostics
 * only — cfgver:counter is a monotonic counter that the probes legitimately bump through
 * cache invalidation, so equality is asserted on the key set and key types, not on values.
 */
async function snapshotRedis(redis: Redis): Promise<RedisSnapshot> {
  const keys = (await redis.keys("*")).sort();
  const snapshot: RedisSnapshot = new Map();
  for (const key of keys) {
    const type = await redis.type(key);
    const ttl = await redis.ttl(key);
    let value = "";
    switch (type) {
      case "string":
        value = (await redis.get(key)) ?? "";
        break;
      case "list":
        value = JSON.stringify(await redis.lrange(key, 0, -1));
        break;
      case "set":
        value = JSON.stringify((await redis.smembers(key)).sort());
        break;
      case "hash":
        value = JSON.stringify(await redis.hgetall(key));
        break;
      case "zset":
        value = JSON.stringify(await redis.zrange(key, 0, "-1", "WITHSCORES"));
        break;
      default:
        value = `<${type}>`;
    }
    snapshot.set(key, { type, value, ttl });
  }
  return snapshot;
}

/**
 * Value-free rendering for the always-printed evidence lines. cfgver:counter is a MONOTONIC
 * counter that cache invalidation legitimately bumps on every probe run, so printing its value
 * would make two identical gate runs differ; the run-to-run invariant is the key set plus each
 * key's TYPE and TTL.
 */
function describeRedisShape(snapshot: RedisSnapshot): string {
  return JSON.stringify(
    [...snapshot.entries()].map(([key, entry]) => ({
      key,
      type: entry.type,
      ttl: entry.ttl,
    })),
  );
}

/** Value-bearing rendering, printed only when a comparison FAILS (values explain a mismatch). */
function describeRedisValues(snapshot: RedisSnapshot): string {
  return JSON.stringify(
    [...snapshot.entries()].map(([key, entry]) => ({
      key,
      type: entry.type,
      value: entry.value,
      ttl: entry.ttl,
    })),
  );
}

type KeyDiff = { readonly removed: string[]; readonly added: string[]; readonly typeChanged: string[] };

function compareKeys(before: RedisSnapshot, after: RedisSnapshot): KeyDiff {
  const removed = [...before.keys()].filter((key) => !after.has(key)).sort();
  const added = [...after.keys()].filter((key) => !before.has(key)).sort();
  const typeChanged = [...before.keys()]
    .filter((key) => {
      const a = after.get(key);
      return a !== undefined && a.type !== before.get(key)?.type;
    })
    .sort();
  return { removed, added, typeChanged };
}

function diffIsEmpty(diff: KeyDiff): boolean {
  return diff.removed.length === 0 && diff.added.length === 0 && diff.typeChanged.length === 0;
}

function describeDiff(diff: KeyDiff): string {
  return `removed=[${diff.removed.join(",")}] added=[${diff.added.join(",")}] typeChanged=[${diff.typeChanged.join(",")}]`;
}

type ProbeRun = {
  readonly name: string;
  readonly exit: number | null;
  readonly total: number;
  readonly failures: number;
  readonly error: string;
};

const PROBES = ["_probe_d55.ts", "_probe_d56.ts", "_probe_claim_d2.ts"] as const;

async function waitReady(redis: Redis): Promise<void> {
  if (redis.status === "ready") return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, 10_000);
    redis.once("ready", () => {
      clearTimeout(timer);
      resolve();
    });
  });
}

function runProbe(name: string): ProbeRun {
  const command = process.platform === "win32" ? "npx.cmd" : "npx";
  const result = spawnSync(command, ["tsx", "--conditions=react-server", `log/${name}`], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 300_000,
    shell: process.platform === "win32",
  });
  const stdout = result.stdout ?? "";
  const totals = /TOTAL=(\d+) FAILURES=(\d+)/.exec(stdout);
  const error =
    result.error === undefined
      ? (result.stderr ?? "").trim().split("\n").slice(-1)[0] ?? ""
      : String(result.error);
  return {
    name,
    exit: result.status,
    total: totals?.[1] === undefined ? -1 : Number.parseInt(totals[1], 10),
    failures: totals?.[2] === undefined ? -1 : Number.parseInt(totals[2], 10),
    error,
  };
}

async function main(): Promise<void> {
  const redis = getRedis();
  await waitReady(redis);

  const today = utcDayKey(new Date());
  const sentinelKey = rejectCounterKey("BOT_UA", today);
  const sentinelOriginal = await redis.get(sentinelKey);

  try {
    // The "real traffic" sentinel: a key a careless probe would delete. No TTL, exactly like
    // a counter written by a real visitor. Seeded BEFORE the `before` snapshot so the key-set
    // equality below needs no exception list; its value is asserted separately by (1).
    await redis.set(sentinelKey, "11");

    const beforeDb = await snapshotDb();
    const beforeRedis = await snapshotRedis(redis);
    console.log(`BEFORE_DB=${JSON.stringify(beforeDb)}`);
    console.log(`BEFORE_REDIS_DBSIZE=${beforeRedis.size}`);
    console.log(`BEFORE_REDIS=${describeRedisShape(beforeRedis)}`);

    // ---------------------------------------------------------------- run the probes
    const runs = PROBES.map((name) => runProbe(name));
    for (const run of runs) {
      console.log(
        `PROBE ${run.name} exit=${String(run.exit)} TOTAL=${run.total} FAILURES=${run.failures}`,
      );
    }

    // ---------------------------------------------------------------- after snapshot
    const afterDb = await snapshotDb();
    const afterRedis = await snapshotRedis(redis);
    console.log(`AFTER_DB=${JSON.stringify(afterDb)}`);
    console.log(`AFTER_REDIS_DBSIZE=${afterRedis.size}`);
    console.log(`AFTER_REDIS=${describeRedisShape(afterRedis)}`);

    // (1) D57 lock — the sentinel a probe would previously have destroyed.
    const sentinelAfter = await redis.get(sentinelKey);
    check(
      `(1) sentinel ${sentinelKey} still == 11`,
      sentinelAfter === "11",
      `value=${sentinelAfter ?? "null"}`,
    );

    // (2) DB row counts identical.
    check(
      "(2) DB counts identical to before",
      JSON.stringify(beforeDb) === JSON.stringify(afterDb),
      `before=${JSON.stringify(beforeDb)} after=${JSON.stringify(afterDb)}`,
    );

    // (3) Redis key set identical (both directions) and DBSIZE unchanged.
    const diff = compareKeys(beforeRedis, afterRedis);
    const keysOk = diffIsEmpty(diff) && afterRedis.size === beforeRedis.size;
    check(
      "(3) Redis key set identical to before",
      keysOk,
      `dbsize=${beforeRedis.size}->${afterRedis.size} ${describeDiff(diff)}${
        keysOk
          ? ""
          : ` beforeValues=${describeRedisValues(beforeRedis)} afterValues=${describeRedisValues(afterRedis)}`
      }`,
    );

    // (4) No key in `after` is absent from `before` — the direction that catches every leak
    // (rl:ip:*, settings:*, tok:*, scratch keys). No exceptions.
    check(
      "(4) no key in after is absent from before",
      diff.added.length === 0,
      `added=[${diff.added.join(",")}]`,
    );

    // (5a/5b) Positive control for the comparator itself. A comparator that never reports a
    // difference would make (3) and (4) meaningless.
    const dirtyKey = `${REDIS_KEY_PREFIX_RATE_IP_DAY}${ipRateLimitKeyPart("203.0.113.9")}`;
    let controlCaught = false;
    let controlDetail = "";
    try {
      await redis.set(dirtyKey, "1", "EX", 60);
      const dirtied = await snapshotRedis(redis);
      const dirtyDiff = compareKeys(beforeRedis, dirtied);
      controlCaught = dirtyDiff.added.includes(dirtyKey);
      controlDetail = `dirtyKey=${dirtyKey} ${describeDiff(dirtyDiff)}`;
    } catch {
      controlCaught = false;
      controlDetail = "redis error";
    } finally {
      try {
        await redis.del(dirtyKey);
      } catch {
        // Probe-owned control key; the clean-again check below reports residue.
      }
    }
    check("(5a) comparator reports a deliberately dirtied rl:ip:day key", controlCaught, controlDetail);

    let controlCleared = false;
    let clearedDetail = "redis error";
    try {
      const cleanAgain = await snapshotRedis(redis);
      const cleanDiff = compareKeys(beforeRedis, cleanAgain);
      controlCleared = diffIsEmpty(cleanDiff) && cleanAgain.size === beforeRedis.size;
      clearedDetail = describeDiff(cleanDiff);
    } catch {
      controlCleared = false;
    }
    check("(5b) comparator is green again once the dirty key is removed", controlCleared, clearedDetail);

    // Each probe: exit 0 AND a TOTAL line that reports FAILURES=0.
    for (const run of runs) {
      check(
        `${run.name} exited 0 with FAILURES=0`,
        run.exit === 0 && run.total > 0 && run.failures === 0,
        `exit=${String(run.exit)} TOTAL=${run.total} FAILURES=${run.failures} stderr=${run.error}`,
      );
    }
  } finally {
    // Restore the sentinel to whatever it was before this gate ran: absent -> deleted, present
    // -> its original value. This is the only key the gate itself touches.
    try {
      if (sentinelOriginal === null) {
        await redis.del(sentinelKey);
      } else {
        await redis.set(sentinelKey, sentinelOriginal);
      }
      const finalValue = await redis.get(sentinelKey);
      check(
        "(final) sentinel restored to its pre-run state",
        sentinelOriginal === null ? finalValue === null : finalValue === sentinelOriginal,
        `key=${sentinelKey} before=${sentinelOriginal ?? "absent"} after=${finalValue ?? "absent"}`,
      );
    } catch {
      check("(final) sentinel restored to its pre-run state", false, "redis error");
    }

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
    console.log(`FAIL  gate threw: ${error instanceof Error ? error.message : String(error)}`);
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectRedis();
    await disconnectPrisma();
  });
