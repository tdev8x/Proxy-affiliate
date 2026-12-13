import { spawnSync } from "node:child_process";

import { ipRateLimitKeyPart } from "@/lib/anti-spam/context";
import { rejectCounterKey, utcDayKey } from "@/lib/anti-spam/reject-counter";
import { REDIS_KEY_PREFIX_RATE_IP_DAY } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";

try {
  process.loadEnvFile();
} catch {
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

function describeRedisShape(snapshot: RedisSnapshot): string {
  return JSON.stringify(
    [...snapshot.entries()].map(([key, entry]) => ({
      key,
      type: entry.type,
      ttl: entry.ttl,
    })),
  );
}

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
    await redis.set(sentinelKey, "11");

    const beforeDb = await snapshotDb();
    const beforeRedis = await snapshotRedis(redis);
    console.log(`BEFORE_DB=${JSON.stringify(beforeDb)}`);
    console.log(`BEFORE_REDIS_DBSIZE=${beforeRedis.size}`);
    console.log(`BEFORE_REDIS=${describeRedisShape(beforeRedis)}`);

    const runs = PROBES.map((name) => runProbe(name));
    for (const run of runs) {
      console.log(
        `PROBE ${run.name} exit=${String(run.exit)} TOTAL=${run.total} FAILURES=${run.failures}`,
      );
    }

    const afterDb = await snapshotDb();
    const afterRedis = await snapshotRedis(redis);
    console.log(`AFTER_DB=${JSON.stringify(afterDb)}`);
    console.log(`AFTER_REDIS_DBSIZE=${afterRedis.size}`);
    console.log(`AFTER_REDIS=${describeRedisShape(afterRedis)}`);

    const sentinelAfter = await redis.get(sentinelKey);
    check(
      `(1) sentinel ${sentinelKey} still == 11`,
      sentinelAfter === "11",
      `value=${sentinelAfter ?? "null"}`,
    );

    check(
      "(2) DB counts identical to before",
      JSON.stringify(beforeDb) === JSON.stringify(afterDb),
      `before=${JSON.stringify(beforeDb)} after=${JSON.stringify(afterDb)}`,
    );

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

    check(
      "(4) no key in after is absent from before",
      diff.added.length === 0,
      `added=[${diff.added.join(",")}]`,
    );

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

    for (const run of runs) {
      check(
        `${run.name} exited 0 with FAILURES=0`,
        run.exit === 0 && run.total > 0 && run.failures === 0,
        `exit=${String(run.exit)} TOTAL=${run.total} FAILURES=${run.failures} stderr=${run.error}`,
      );
    }
  } finally {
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
