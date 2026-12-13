// D59 gate — probe isolation & ClickLog cleanup. Observes only; it never creates the probe
// campaigns itself (each probe does that). It runs the 7 isolated probes twice, asserts the
// global ClickLog / VisitorSession counts are unchanged after EACH round, asserts Redis is
// byte-identical (key set + values) after each round, and then runs a one-row self-test to
// prove the detector is not a no-op (inject +1 -> detect -> delete -> restore).
//
// Run: npx.cmd tsx --conditions=react-server log/_probe_d59_gate.ts
//
// Exactly 12 checks; TOTAL=12/FAILURES=0 is the expected result. (D61 Part 2 made the Redis
// isolation a permanent contract: the 7 probes now restore every key they touch, and this
// gate locks that in with R1-RD / R2-RD / SELF-RD / KEEPTTL. D61 Part 3 added (FINAL-RD): the
// final keyspace assertion is now a real record() check in the .finally, so a mismatch fails
// the gate instead of only flipping the exit code.)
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
  // env already present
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

// Sentinel for the D57 poison path: a no-TTL reject counter the probes must restore to "11".
const UTC_TODAY = new Date().toISOString().slice(0, 10);
const SENTINEL_KEY = `${REDIS_KEY_PREFIX_REJECT_COUNTER}bot_ua:${UTC_TODAY}`;
// Synthetic key for the KEEPTTL discriminator. A 1999 date can never collide with a real
// UTC day, and it sits under rl:rej: so the value-restore branch applies.
const KEEPTTL_KEY = `${REDIS_KEY_PREFIX_REJECT_COUNTER}bot_ua:1999-01-01`;

let failures = 0;
let total = 0;

// Set once the pristine precondition is accepted; the .finally cleanup/assertion is skipped
// when it is false so a dirty-but-unaccepted Redis is never mutated by the gate.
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

// ---------------------------------------------------------------------------------------
// Probe output parsing (D61 Part 2). runProbe returns parsed FACTS, not just a boolean, so
// the new checks can assert cold-start skips and the restore count.
// ---------------------------------------------------------------------------------------
type ProbeRun = {
  ok: boolean;
  totalContractSeen: boolean;
  failures: number | null;
  coldStartSkips: number | null;
  restored: number | null;
};

/** Last `TOTAL=<n> FAILURES=<n>` in the stream, or null if none matched the contract. */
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

/** Last `group 1` number matched by `re`, or null if the pattern never matched. */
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

/** Run one probe; parse its exit status, TOTAL contract, coldStartSkips and restore count. */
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
    // TOTAL= present but not parseable as the contract -> contract breach.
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

// ---------------------------------------------------------------------------------------
// Redis key-set + value diff (TTL is deliberately NOT compared: it counts down between
// snapshots, so comparing it produces unavoidable flake).
// ---------------------------------------------------------------------------------------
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
  // ==================================================================
  // STEP 1 — pristine precondition. FAIL-FAST, never clean or repair.
  // ==================================================================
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
    return; // .finally skips cleanup/assertion because we never seeded or mutated anything.
  }

  console.log(
    `PRECONDITION OK state=${stateA ? "A" : "B"} dbsize=${pristine.dbsize} keys=[${pKeys.join(", ")}]`,
  );
  pristineKeySet = pKeys;
  pristineAccepted = true;

  // ==================================================================
  // STEP 2 — seed the reject sentinel, then take the `baseline` snapshot.
  // ==================================================================
  // No TTL on purpose: TTL must read -1 throughout, which is exactly what KEEPTTL preserves.
  await withStandaloneRedis((redis) => redis.set(SENTINEL_KEY, "11"));
  const redisBaseline = await snapshotRedisKeys();
  const dbBaseline = await snapshot();

  const prisma = getPrisma();

  // ==================================================================
  // STEP 3 — rounds 1 and 2. Snapshot DB + Redis after each round.
  // ==================================================================
  let allProbesOk = true;
  let restoredSum = 0;
  const coldStartByRound: Record<number, number | null> = { 1: null, 2: null };
  const afterRound: Record<number, Snapshot> = {};
  const redisAfter: Record<number, RedisSnapshot> = {};

  for (const round of [1, 2]) {
    for (const name of PROBES) {
      const run = runProbe(name, round);
      if (!run.ok) allProbesOk = false;
      // A null `restored` means restoreRedisKeys hit its catch path; count it as 0, not unknown.
      restoredSum += run.restored ?? 0;
      if (run.coldStartSkips !== null) coldStartByRound[round] = run.coldStartSkips;
    }
    afterRound[round] = await snapshot();
    redisAfter[round] = await snapshotRedisKeys();
  }

  const r1 = afterRound[1]!;
  const r2 = afterRound[2]!;

  // ==================================================================
  // STEP 4 — the in-step checks, in order. (FINAL-RD is recorded later,
  // inside .finally, after cleanup — that is check 12.)
  // ==================================================================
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

  // (ALL) — both rounds must produce coldStartSkips > 0. Both are asserted so a regression
  // confined to round 1 cannot be masked by round 2. Folded into one check to stay at 11.
  const r1cs = coldStartByRound[1] ?? null;
  const r2cs = coldStartByRound[2] ?? null;
  const allOk = allProbesOk && r1cs !== null && r2cs !== null && r1cs > 0 && r2cs > 0;
  record(
    allOk,
    "(ALL) 7 probes exit 0 both rounds; TOTAL FAILURES=0; coldStartSkips>0 both",
    `r1cs=${r1cs === null ? "null" : r1cs} r2cs=${r2cs === null ? "null" : r2cs} allOk=${allProbesOk}`,
  );

  // (R1-RD) / (R2-RD) — Redis key set + values identical to `baseline` after each round.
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

  // ==================================================================
  // SELF-TEST — prove the detector reacts to a real +1 row.
  // ==================================================================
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

  // Cleanup in the forced FK order (ClickLog -> AffiliateLink -> Campaign), matching D59.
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

  // (SELF-RD) — two independent assertions, both required.
  //  (a) the sentinel still holds "11" with NO expiry, read BEFORE the .finally deletes it.
  //      KEEPTTL is what keeps ttl at -1; a plain SET on an already-no-TTL key also yields
  //      -1, so (a) alone cannot prove KEEPTTL survived — that is what (KEEPTTL) below is
  //      for. Do not "simplify" (KEEPTTL) away.
  //  (b) the restore path actually fired: sum of parsed `restored` over all 14 probe runs
  //      >= 2 (expected exactly 1/round from d11a). Use >= 2 so a future extra rl:rej
  //      producer does not break the gate. This exists because (a) alone is vacuously true
  //      if d11a crashes before reaching the route: 11 would still equal 11 with nothing
  //      restored, proving nothing.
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

  // (KEEPTTL) — run LAST. Proves restoreRedisKeys preserves a live expiry rather than
  // re-applying the snapshot's TTL. A naive SET k v1 EX 600 -> snapshot -> restore passes
  // for BOTH a correct KEEPTTL implementation and a wrong one that substitutes the
  // snapshot's ttl of 600, so the ttl is shrunk AFTER the snapshot to make them diverge.
  await withStandaloneRedis((redis) => redis.set(KEEPTTL_KEY, "100", "EX", 600));
  const keepTtlSnapshot = await snapshotRedisKeys(); // records ttl ~600
  await withStandaloneRedis((redis) => redis.expire(KEEPTTL_KEY, 300)); // ttl now ~300
  await withStandaloneRedis((redis) => redis.incr(KEEPTTL_KEY)); // value 101, ttl ~300 (INCR keeps ttl)
  await restoreRedisKeys(keepTtlSnapshot);
  const synthState = (await snapshotRedisKeys()).get(KEEPTTL_KEY);
  const synthVal = synthState?.value ?? null;
  const synthTtl = synthState?.ttl ?? null;
  // 0 < ttl <= 400 is the only stable discriminator: KEEPTTL keeps ~299; a snapshot-ttl
  // substitution would give ~600, which fails the upper bound.
  const keepTtlOk = synthVal === "100" && synthTtl !== null && synthTtl > 0 && synthTtl <= 400;
  record(
    keepTtlOk,
    "(KEEPTTL) restore preserves a live TTL instead of the snapshot's",
    `value=${synthVal ?? "absent"} ttl=${synthTtl === null ? "absent" : synthTtl}`,
  );
}

main()
  .catch((error: unknown) => {
    // A crash is itself a failed gate; record it against the check budget.
    total += 1;
    failures += 1;
    console.log(`FAIL  gate threw  [${error instanceof Error ? error.message : String(error)}]`);
  })
  .finally(async () => {
    try {
      if (pristineAccepted) {
        // 1. delete the sentinel key(s) seeded above
        await withStandaloneRedis((redis) => redis.del(SENTINEL_KEY));
        // 2. delete the synthetic KEEPTTL key (even if the KEEPTTL assertion failed)
        await withStandaloneRedis((redis) => redis.del(KEEPTTL_KEY));
        // 3. final snapshot of the whole keyspace
        const fin = await listAllRedisKeys();
        const actual = fin.keys.slice().sort();
        // 4. assert final === pristine ∪ {cfgver:counter}. cfgver:counter is created by the
        //    app on first read and grows monotonically, so a state-A (empty) pristine becomes
        //    just {cfgver:counter}. Its VALUE is never asserted — it is never reverted.
        const expectedSet = new Set<string>(pristineKeySet);
        expectedSet.add(REDIS_KEY_VERSION_COUNTER);
        const expected = [...expectedSet].sort();
        const equal =
          actual.length === expected.length && actual.every((key, i) => key === expected[i]);
        // 5. FINAL-RD is a REAL record() check, not a bare exitCode flip: it increments the
        //    counters so `EXIT != 0` iff `FAILURES > 0` holds even on a keyspace mismatch.
        record(
          equal,
          "(FINAL-RD) keyspace equals pristine + cfgver:counter",
          `expected=[${expected.join(", ")}] actual=[${actual.join(", ")}]`,
        );
        // 6. report the final keyspace (the operator greps this line)
        console.log(`FINAL_DBSIZE=${fin.dbsize} keys=[${actual.join(", ")}]`);
      }
    } catch (error: unknown) {
      // A throw here must not leave FAILURES=0: record it against the check budget too.
      record(
        false,
        "(FINAL-RD) cleanup threw",
        error instanceof Error ? error.message : String(error),
      );
    }
    // 7. release Postgres
    await disconnectPrisma();
    // 8. summary — printed LAST, AFTER the FINAL-RD record() call incremented the counters
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  });
