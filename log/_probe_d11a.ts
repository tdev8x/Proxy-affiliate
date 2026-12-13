import { spawnSync } from "node:child_process";

import { GET } from "@/app/r/[slug]/route";
import { COOKIE_VISITOR_ID } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis } from "@/lib/db/redis";
import {
  deriveVisitorKey,
  isWellFormedVisitorValue,
  mintVisitorValue,
  parseVisitorCookie,
  resolveVisitor,
  serializeVisitorCookie,
} from "@/lib/visitor/identity";
import {
  cleanupProbeCampaign,
  ensureProbeCampaign,
  restoreRedisKeys,
  snapshotRedisKeys,
  type RedisSnapshot,
} from "./_probe_support";

try {
  process.loadEnvFile();
} catch {
}

const CLOSED_REDIS_URL = "redis://127.0.0.1:6399";
const PHASE = process.argv[2] ?? "main";

let redisBefore: RedisSnapshot | null = null;

const SLUG = "probe-d11a";

const TOTAL_MAX_AGE = "Max-Age=34560000";

let passed = 0;
let failed = 0;

function record(ok: boolean, label: string, measured: string): void {
  if (ok) {
    passed += 1;
    console.log(`PASS  ${label}  [${measured}]`);
  } else {
    failed += 1;
    console.log(`FAIL  ${label}  [${measured}]`);
  }
}

function cookieValueFrom(setCookie: string): string | null {
  const match = new RegExp(`(?:^|;\\s*)${COOKIE_VISITOR_ID}=([^;]+)`).exec(setCookie);
  return match === null ? null : (match[1] ?? null);
}

function browserHeaders(): Headers {
  return new Headers({
    "user-agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36",
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": "203.0.113.77",
  });
}

function callRoute(headers: Headers, slug: string): Promise<Response> {
  return GET(new Request(`http://localhost:3000/r/${slug}`, { headers }), {
    params: Promise.resolve({ slug }),
  });
}

function garbageCookie(i: number): string {
  let body = `${i}#`;
  const extra = (i * 37) % 50;
  for (let j = 0; j < extra; j += 1) {
    body += String.fromCharCode(33 + ((i * 7 + j * 13) % 90));
  }
  return i % 2 === 0 ? `${COOKIE_VISITOR_ID}=${body}` : body;
}

function runUnits(): void {
  {
    const resolved = resolveVisitor(null, false);
    const raw = resolved.setCookie === null ? null : cookieValueFrom(resolved.setCookie);
    const rawLength = raw === null ? -1 : raw.length;
    const wellFormed = raw !== null && isWellFormedVisitorValue(raw);
    const ok =
      resolved.setCookie !== null && wellFormed && rawLength === 43 && resolved.visitorKey.length === 64;
    record(
      ok,
      "(a) absent cookie mints 43-char base64url + emits Set-Cookie",
      `setCookie=${resolved.setCookie !== null} rawLen=${rawLength} wellFormed=${wellFormed} keyLen=${resolved.visitorKey.length}`,
    );
  }

  {
    const raw = mintVisitorValue();
    const resolved = resolveVisitor(`${COOKIE_VISITOR_ID}=${raw}`, false);
    const keyMatches = resolved.visitorKey === deriveVisitorKey(raw);
    record(
      resolved.setCookie === null && keyMatches,
      "(b) well-formed existing cookie reused, NO Set-Cookie",
      `setCookie=${resolved.setCookie !== null} keyMatches=${keyMatches}`,
    );
  }

  {
    let threw = 0;
    let minted = 0;
    const keys = new Set<string>();
    for (let i = 0; i < 100; i += 1) {
      try {
        const resolved = resolveVisitor(garbageCookie(i), false);
        keys.add(resolved.visitorKey);
        if (resolved.setCookie !== null) {
          minted += 1;
        }
      } catch {
        threw += 1;
      }
    }
    record(
      threw === 0 && minted === 100 && keys.size === 100,
      "(c) 100 garbage values: no throw, no reused key",
      `threw=${threw} minted=${minted} uniqueKeys=${keys.size}`,
    );
  }

  {
    const dup = `${COOKIE_VISITOR_ID}=a; ${COOKIE_VISITOR_ID}=b`;
    const dupFirstWins = parseVisitorCookie(dup) === "a" && parseVisitorCookie(dup) === "a";
    const dupBothMint =
      resolveVisitor(dup, false).setCookie !== null && resolveVisitor(dup, false).setCookie !== null;

    const valid = mintVisitorValue();
    let big = `${COOKIE_VISITOR_ID}=${valid}`;
    while (big.length < 10_240) {
      big += `; pad${big.length}=x`;
    }
    const bigStable = parseVisitorCookie(big) === valid && parseVisitorCookie(big) === valid;
    const bigReused =
      resolveVisitor(big, false).setCookie === null &&
      resolveVisitor(big, false).visitorKey === deriveVisitorKey(valid);

    let junk = "";
    while (junk.length < 10_240) {
      junk += "garbage-without-equals;";
    }
    const junkNull = parseVisitorCookie(junk) === null && parseVisitorCookie(junk) === null;

    record(
      dupFirstWins && dupBothMint && bigStable && bigReused && junkNull,
      "(d) duplicate cookie + 10 KB header resolve deterministically",
      `dupFirstWins=${dupFirstWins} dupBothMint=${dupBothMint} bigExtract=${bigStable} bigReused=${bigReused} junkNull=${junkNull} bigLen=${big.length}`,
    );
  }

  {
    const raw = mintVisitorValue();
    const a = resolveVisitor(`${COOKIE_VISITOR_ID}=${raw}`, false).visitorKey;
    const b = resolveVisitor(`${COOKIE_VISITOR_ID}=${raw}`, false).visitorKey;
    const other = resolveVisitor(`${COOKIE_VISITOR_ID}=${mintVisitorValue()}`, false).visitorKey;
    const same = a === b;
    const differ = a !== other;
    const hex = /^[0-9a-f]{64}$/.test(a);
    record(
      same && differ && hex,
      "(e) same raw -> same key; different raw -> different key",
      `same=${same} different=${differ} hex64=${hex}`,
    );
  }

  {
    const raw = mintVisitorValue();
    const dev = serializeVisitorCookie(raw, false);
    const prod = serializeVisitorCookie(raw, true);
    const exact =
      dev === `${COOKIE_VISITOR_ID}=${raw}; Path=/; HttpOnly; SameSite=Lax; Max-Age=34560000`;
    const devFlags = dev.includes("HttpOnly") && dev.includes("SameSite=Lax") && dev.includes(TOTAL_MAX_AGE);
    const devNoSecure = !dev.includes("Secure");
    const prodSecure = prod.includes("Secure");
    record(
      exact && devFlags && devNoSecure && prodSecure,
      "(f) Set-Cookie HttpOnly + SameSite=Lax + Max-Age=34560000, Secure only in prod",
      `exact=${exact} devFlags=${devFlags} devNoSecure=${devNoSecure} prodSecure=${prodSecure}`,
    );
  }
}

async function runG(visitorKeys: string[]): Promise<void> {
  const prisma = getPrisma();
  const raw = mintVisitorValue();
  const key = deriveVisitorKey(raw);
  visitorKeys.push(key);

  const before = await prisma.visitorSession.count({ where: { visitorKey: key } });
  const clicksBefore = await prisma.clickLog.count();

  const headers1 = browserHeaders();
  headers1.set("cookie", `${COOKIE_VISITOR_ID}=${raw}`);
  const headers2 = browserHeaders();
  headers2.set("cookie", `${COOKIE_VISITOR_ID}=${raw}`);

  const res1 = await callRoute(headers1, SLUG);
  const res2 = await callRoute(headers2, SLUG);

  const row = await prisma.visitorSession.findUnique({ where: { visitorKey: key } });
  const after = await prisma.visitorSession.count({ where: { visitorKey: key } });
  const clicksAfter = await prisma.clickLog.count();

  const malformed = await callRoute(browserHeaders(), "BAD_SLUG!");
  const gateRejected = await callRoute(new Headers(), SLUG);

  const noCookie1 = res1.headers.get("set-cookie") === null;
  const noCookie2 = res2.headers.get("set-cookie") === null;
  const malformedNoCookie = malformed.status === 503 && malformed.headers.get("set-cookie") === null;
  const gateNoCookie = gateRejected.status === 503 && gateRejected.headers.get("set-cookie") === null;
  const lastSeenOk = row !== null && row.lastSeenAt.getTime() >= row.firstSeenAt.getTime();
  const clickCountOk = row !== null && row.clickCount === 2;
  const ringOk = row !== null && row.recentLinkIds.length === 2;
  const clickLogOk = clicksAfter === clicksBefore + 2;

  const ok =
    before === 0 &&
    after === 1 &&
    row !== null &&
    clickCountOk &&
    ringOk &&
    clickLogOk &&
    lastSeenOk &&
    res1.status === 200 &&
    res2.status === 200 &&
    noCookie1 &&
    noCookie2 &&
    malformedNoCookie &&
    gateNoCookie;

  record(
    ok,
    "(g) two gated calls, same cookie -> 1 VisitorSession, clickCount 2, ClickLog +2, ring len 2",
    `before=${before} after=${after} clickCount=${row === null ? -1 : row.clickCount} ringLen=${row === null ? -1 : row.recentLinkIds.length} clickLog=${clicksBefore}->${clicksAfter} lastSeen>=firstSeen=${lastSeenOk} status=${res1.status},${res2.status} setCookie=${!noCookie1},${!noCookie2} malformedNoCookie=${malformedNoCookie} gateNoCookie=${gateNoCookie}`,
  );

  const totalVisitors = await prisma.visitorSession.count();
  const totalClicks = await prisma.clickLog.count();
  console.log(`INFO  after (g): VisitorSession total=${totalVisitors} ClickLog total=${totalClicks}`);
}

function spawnHChild(): void {
  const scriptPath = process.argv[1] ?? "log/_probe_d11a.ts";
  const child = spawnSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", scriptPath, "h"],
    { cwd: process.cwd(), env: process.env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  );
  if (child.stdout !== null && child.stdout.length > 0) {
    process.stdout.write(child.stdout);
  }
  if (child.stderr !== null && child.stderr.length > 0) {
    process.stderr.write(child.stderr);
  }
  if (child.status === null || child.status !== 0) {
    failed += 1;
    console.log(`FAIL  (h) child exited non-zero  [exit=${child.status ?? "null"}]`);
  } else {
    passed += 1;
  }
}

async function runH(): Promise<boolean> {
  process.env.REDIS_URL = CLOSED_REDIS_URL;

  const prisma = getPrisma();
  const before = await prisma.visitorSession.count();

  const res = await callRoute(browserHeaders(), SLUG);
  const setCookie = res.headers.get("set-cookie");
  const statusOk = res.status === 200;
  const cookieOk = setCookie !== null;

  let rowInfo = "no-cookie";
  if (setCookie !== null) {
    const raw = cookieValueFrom(setCookie);
    if (raw !== null) {
      const key = deriveVisitorKey(raw);
      const row = await prisma.visitorSession.findUnique({ where: { visitorKey: key } });
      rowInfo = `rowWritten=${row !== null}`;
      const removed = await prisma.visitorSession.deleteMany({ where: { visitorKey: key } });
      rowInfo += ` cleanedUp=${removed.count}`;
    }
  }

  console.log(
    `${statusOk && cookieOk ? "PASS" : "FAIL"}  (h) route 200 + Set-Cookie with Redis down, Postgres up  [status=${res.status} setCookie=${cookieOk} ${rowInfo} totalBefore=${before}]`,
  );
  return statusOk && cookieOk;
}

async function main(): Promise<void> {
  if (PHASE === "h") {
    const ok = await runH();
    process.exitCode = ok ? 0 : 1;
    return;
  }

  redisBefore = await snapshotRedisKeys();
  const campaign = await ensureProbeCampaign(SLUG);
  const visitorKeys: string[] = [];
  try {
    runUnits();
    await runG(visitorKeys);
    spawnHChild();
  } catch (error: unknown) {
    failed += 1;
    console.log(`FAIL  probe threw: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  } finally {
    await cleanupProbeCampaign(campaign.campaignId, visitorKeys);
  }

  console.log("");
  console.log(`TOTAL=${passed + failed} FAILURES=${failed}`);
  if (failed > 0) {
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    failed += 1;
    console.log(`FAIL  probe threw: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (PHASE === "h") {
      await disconnectRedis();
      await disconnectPrisma();
      return;
    }
    if (redisBefore !== null) {
      const redisDiff = await restoreRedisKeys(redisBefore);
      console.log(`REDIS_RESTORE deleted=${redisDiff.deleted} kept=${redisDiff.kept} restored=${redisDiff.restored}`);
    } else {
      console.log("REDIS_RESTORE skipped: snapshot never taken");
    }
    await disconnectRedis();
    await disconnectPrisma();
  });
