import { spawnSync } from "node:child_process";

import { REDIS_KEY_PREFIX_REJECT_COUNTER, REDIS_KEY_VERSION_COUNTER } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import {
  listAllRedisKeys,
  restoreRedisKeys,
  snapshotRedisKeys,
  withStandaloneRedis,
  type RedisSnapshot,
} from "./_probe_support";

try {
  process.loadEnvFile();
} catch {
}

const PROBES = [
  "_probe_c3",
  "_probe_d10_coldstart",
  "_probe_d10_noquery",
  "_probe_d10_privacy",
  "_probe_d11a",
  "_probe_d32a_direct",
  "_probe_d32a_token",
] as const;

const SELFTEST_SLUG = "probe-d59-selftest";

const UTC_TODAY = new Date().toISOString().slice(0, 10);
const SENTINEL_KEY = `${REDIS_KEY_PREFIX_REJECT_COUNTER}bot_ua:${UTC_TODAY}`;
const KEEPTTL_KEY = `${REDIS_KEY_PREFIX_REJECT_COUNTER}bot_ua:1999-01-01`;

let failures = 0;
let total = 0;

let pristineAccepted = false;
let pristineKeySet: string[] = [];

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

type Snapshot = { click: number; visitor: number };

async function snapshot(): Promise<Snapshot> {
  const prisma = getPrisma();
  return { click: await prisma.clickLog.count(), visitor: await prisma.visitorSession.count() };
}

function fmt(s: Snapshot): string {
  return `click=${s.click} visitor=${s.visitor}`;
}

type ProbeRun = {
  ok: boolean;
  totalContractSeen: boolean;
  failures: number | null;
  coldStartSkips: number | null;
  restored: number | null;
};

function lastContract(text: string): { total: number; failures: number } | null {
  const re = /TOTAL=(\d+) FAILURES=(\d+)/g;
  let last: { total: number; failures: number } | null = null;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    last = { total: Number(m[1]), failures: Number(m[2]) };
    if (m.index === re.lastIndex) re.lastIndex += 1;
  }
  return last;
}

function lastNumber(re: RegExp, text: string): number | null {
  const g = new RegExp(re.source, "g");
  let last: number | null = null;
  let m: RegExpExecArray | null;
  while ((m = g.exec(text)) !== null) {
    last = Number(m[1]);
    if (m.index === g.lastIndex) g.lastIndex += 1;
  }
  return last;
}

function runProbe(name: string, round: number): ProbeRun {
  const result = spawnSync("npx.cmd", ["tsx", "--conditions=react-server", `log/${name}.ts`], {
    encoding: "utf8",
    shell: true,
  });
  const status = result.status;
  const stdout = result.stdout ?? "";
  const exitOk = status === 0;

  const contract = lastContract(stdout);
  const totalContractSeen = contract !== null;
  let totalContractOk = true;
  let failures: number | null = null;
  if (contract !== null) {
    failures = contract.failures;
    totalContractOk = contract.failures === 0;
  } else if (stdout.includes("TOTAL=")) {
    totalContractOk = false;
  }

  const coldStartSkips = lastNumber(/coldStartSkips:\s*(\d+)/, stdout);
  const restored = lastNumber(/restored=(\d+)/, stdout);

  process.stdout.write(`ROUND=${round} ${name} exit=${status ?? "null"}\n`);

  if (!exitOk && result.stderr !== null && result.stderr.length > 0) {
    process.stderr.write(`[${name} round ${round}] ${result.stderr}\n`);
  }

  return {
    ok: exitOk && totalContractOk,
    totalContractSeen,
    failures,
    coldStartSkips,
    restored,
  };
}

type RedisDiff = { added: string[]; removed: string[]; changed: string[] };

function diffRedis(before: RedisSnapshot, after: RedisSnapshot): RedisDiff {
  const added: string[] = [];
  const removed: string[] = [];
  const changed: string[] = [];
  for (const key of after.keys()) {
    if (!before.has(key)) added.push(key);
  }
  for (const key of before.keys()) {
    if (!after.has(key)) removed.push(key);
  }
  for (const [key, state] of before) {
    const now = after.get(key);
    if (now !== undefined && now.value !== state.value) {
      changed.push(`${key}:${state.value}->${now.value}`);
    }
  }
  added.sort();
  removed.sort();
  changed.sort();
  return { added, removed, changed };
}

function fmtRedisDiff(d: RedisDiff): string {
  return `added=[${d.added.join(",")}] removed=[${d.removed.join(",")}] changed=[${d.changed.join(",")}]`;
}

async function main(): Promise<void> {
  const pristine = await listAllRedisKeys();
  const pKeys = pristine.keys.slice().sort();
  const stateA = pristine.dbsize === 0;
  const stateB =
    pristine.dbsize === 1 && pKeys.length === 1 && pKeys[0] === REDIS_KEY_VERSION_COUNTER;

  if (!stateA && !stateB) {
    console.log(`PRECONDITION FAIL keys=[${pKeys.join(", ")}]`);
    record(
      false,
      "(PRECOND) pristine baseline is empty or cfgver:counter only",
      `dbsize=${pristine.dbsize} keys=[${pKeys.join(", ")}]`,
    );
    pristineAccepted = false;
    return;
  }

  console.log(
    `PRECONDITION OK state=${stateA ? "A" : "B"} dbsize=${pristine.dbsize} keys=[${pKeys.join(", ")}]`,
  );
  pristineKeySet = pKeys;
  pristineAccepted = true;

  await withStandaloneRedis((redis) => redis.set(SENTINEL_KEY, "11"));
  const redisBaseline = await snapshotRedisKeys();
  const dbBaseline = await snapshot();

  const prisma = getPrisma();

  let allProbesOk = true;
  let restoredSum = 0;
  const coldStartByRound: Record<number, number | null> = { 1: null, 2: null };
  const afterRound: Record<number, Snapshot> = {};
  const redisAfter: Record<number, RedisSnapshot> = {};

  for (const round of [1, 2]) {
    for (const name of PROBES) {
      const run = runProbe(name, round);
      if (!run.ok) allProbesOk = false;
      restoredSum += run.restored ?? 0;
      if (run.coldStartSkips !== null) coldStartByRound[round] = run.coldStartSkips;
    }
    afterRound[round] = await snapshot();
    redisAfter[round] = await snapshotRedisKeys();
  }

  const r1 = afterRound[1]!;
  const r2 = afterRound[2]!;

  record(
    r1.click === dbBaseline.click,
    "(R1-CL) ClickLog unchanged after round 1",
    `baseline=${dbBaseline.click} after=${r1.click}`,
  );
  record(
    r1.visitor === dbBaseline.visitor,
    "(R1-VS) VisitorSession unchanged after round 1",
    `baseline=${dbBaseline.visitor} after=${r1.visitor}`,
  );
  record(
    r2.click === dbBaseline.click,
    "(R2-CL) ClickLog unchanged after round 2",
    `baseline=${dbBaseline.click} after=${r2.click}`,
  );
  record(
    r2.visitor === dbBaseline.visitor,
    "(R2-VS) VisitorSession unchanged after round 2",
    `baseline=${dbBaseline.visitor} after=${r2.visitor}`,
  );

  const r1cs = coldStartByRound[1] ?? null;
  const r2cs = coldStartByRound[2] ?? null;
  const allOk = allProbesOk && r1cs !== null && r2cs !== null && r1cs > 0 && r2cs > 0;
  record(
    allOk,
    "(ALL) 7 probes exit 0 both rounds; TOTAL FAILURES=0; coldStartSkips>0 both",
    `r1cs=${r1cs === null ? "null" : r1cs} r2cs=${r2cs === null ? "null" : r2cs} allOk=${allProbesOk}`,
  );

  {
    const diff = diffRedis(redisBaseline, redisAfter[1]!);
    record(
      diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0,
      "(R1-RD) Redis key set + values identical after round 1",
      fmtRedisDiff(diff),
    );
  }
  {
    const diff = diffRedis(redisBaseline, redisAfter[2]!);
    record(
      diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0,
      "(R2-RD) Redis key set + values identical after round 2",
      fmtRedisDiff(diff),
    );
  }

  await prisma.campaign.deleteMany({ where: { slug: SELFTEST_SLUG } });
  const campaign = await prisma.campaign.create({
    data: {
      slug: SELFTEST_SLUG,
      name: `probe ${SELFTEST_SLUG}`,
      isActive: true,
      startAt: null,
      endAt: null,
      timezone: "Asia/Ho_Chi_Minh",
      fallbackUrl: null,
      preferredTags: [],
    },
  });
  const link = await prisma.affiliateLink.create({
    data: {
      campaignId: campaign.id,
      label: "SELFTEST",
      destinationUrl: "https://shopee.vn/product/9000/9000",
      urlHash: `d59-selftest-0`,
      provider: "SHOPEE",
      weight: 100,
      isActive: true,
      role: "DEAL",
      archivedAt: null,
      tags: [],
    },
  });
  await prisma.clickLog.create({
    data: {
      campaignId: campaign.id,
      linkId: link.id,
      visitorSessionId: null,
      stage: "REQUEST",
      isValid: true,
      rejectReason: "NONE",
      platform: "SHOPEE",
      linkRole: "DEAL",
      ipHash: "d59-selftest-ip-hash",
      userAgentHash: null,
      countryCode: null,
    },
  });

  const injected = await snapshot();
  const detectOk = injected.click !== dbBaseline.click || injected.visitor !== dbBaseline.visitor;
  record(
    detectOk,
    "(SELF-DETECT) injected +1 row is detected as delta != 0",
    `baseline=${fmt(dbBaseline)} injected=${fmt(injected)}`,
  );

  await prisma.clickLog.deleteMany({ where: { campaignId: campaign.id } });
  await prisma.affiliateLink.deleteMany({ where: { campaignId: campaign.id } });
  await prisma.campaign.deleteMany({ where: { id: campaign.id } });

  const restoredDb = await snapshot();
  const restoreOk =
    restoredDb.click === dbBaseline.click && restoredDb.visitor === dbBaseline.visitor;
  record(
    restoreOk,
    "(SELF-RESTORE) baseline restored exactly after selftest cleanup",
    `baseline=${fmt(dbBaseline)} restored=${fmt(restoredDb)}`,
  );

  const sentinelState = (await snapshotRedisKeys()).get(SENTINEL_KEY);
  const sentinelVal = sentinelState?.value ?? null;
  const sentinelTtl = sentinelState?.ttl ?? null;
  const sentinelOk = sentinelVal === "11" && sentinelTtl === -1;
  const restoreFired = restoredSum >= 2;
  record(
    sentinelOk && restoreFired,
    "(SELF-RD) sentinel=11 ttl=-1 and restore path fired (restoredSum>=2)",
    `sentinel=${sentinelVal ?? "absent"} ttl=${sentinelTtl ?? "absent"} restoredSum=${restoredSum}`,
  );

  await withStandaloneRedis((redis) => redis.set(KEEPTTL_KEY, "100", "EX", 600));
  const keepTtlSnapshot = await snapshotRedisKeys();
  await withStandaloneRedis((redis) => redis.expire(KEEPTTL_KEY, 300));
  await withStandaloneRedis((redis) => redis.incr(KEEPTTL_KEY));
  await restoreRedisKeys(keepTtlSnapshot);
  const synthState = (await snapshotRedisKeys()).get(KEEPTTL_KEY);
  const synthVal = synthState?.value ?? null;
  const synthTtl = synthState?.ttl ?? null;
  const keepTtlOk = synthVal === "100" && synthTtl !== null && synthTtl > 0 && synthTtl <= 400;
  record(
    keepTtlOk,
    "(KEEPTTL) restore preserves a live TTL instead of the snapshot's",
    `value=${synthVal ?? "absent"} ttl=${synthTtl === null ? "absent" : synthTtl}`,
  );
}

main()
  .catch((error: unknown) => {
    total += 1;
    failures += 1;
    console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  })
  .finally(async () => {
    try {
      if (pristineAccepted) {
        await withStandaloneRedis((redis) => redis.del(SENTINEL_KEY));
        await withStandaloneRedis((redis) => redis.del(KEEPTTL_KEY));
        const fin = await listAllRedisKeys();
        const actual = fin.keys.slice().sort();
        const expectedSet = new Set<string>(pristineKeySet);
        expectedSet.add(REDIS_KEY_VERSION_COUNTER);
        const expected = [...expectedSet].sort();
        const equal =
          actual.length === expected.length && actual.every((key, i) => key === expected[i]);
        record(
          equal,
          "(FINAL-RD) keyspace equals pristine + cfgver:counter",
          `expected=[${expected.join(", ")}] actual=[${actual.join(", ")}]`,
        );
        console.log(`FINAL_DBSIZE=${fin.dbsize} keys=[${actual.join(", ")}]`);
      }
    } catch (error: unknown) {
      record(
        false,
        "(FINAL-RD) cleanup threw",
        error instanceof Error ? error.message : String(error),
      );
    }
    await disconnectPrisma();
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  });
