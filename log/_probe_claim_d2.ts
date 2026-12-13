// Probe #D2 — public claim surface (Silent Bridge v2 claim, part 2 of 3).
//
// Run: node --conditions=react-server --import tsx log/_probe_claim_d2.ts
//
// Prints PASS/FAIL per acceptance row with measured values and exits non-zero on any FAIL.
// A10 needs a process whose REDIS_URL points at a closed port, so the probe spawns a second
// copy of ITSELF with --redis-down and a closed-port URL instead of pretending Redis is
// down in-process. Every ClickLog row, tok:* / settings:* Redis key and SystemSetting value
// the probe touches is removed or restored in a finally block. No token, cookie, signature,
// secret, raw IP or full hash is ever printed: only booleans, counts and statuses.
//
// D59 exemption: case (A12) still reads campaign slug "demo" on purpose. The probe deletes
// every row it causes — its ClickLog rows by the known ipHash set and its demo VisitorSession
// by the Set-Cookie-derived visitorKey — so it was measured at ΔClickLog=0 / ΔVisitorSession=0.
// D59 leaves it UNCHANGED; a dedicated slug would add risk without changing the measured
// delta. Do not convert this file.
import { spawnSync } from "node:child_process";
import { createHmac, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { ClickStage, RejectReason } from "@prisma/client";

import * as claimRoute from "@/app/api/claim/route";
import { GET as INTERSTITIAL_GET } from "@/app/r/[slug]/route";
import { ipRateLimitKeyPart } from "@/lib/anti-spam/context";
import { hashIp } from "@/lib/click-log/record";
import {
  CLAIM_REJECT_GLOBAL_KEY_PART,
  CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN,
  CLAIM_REJECT_LOG_LIMIT_PER_MIN,
  CLAIM_REPLAY_WINDOW_S,
  CLAIM_THANKYOU_PATH,
  REDIS_KEY_PREFIX_CLAIM_OK,
  REDIS_KEY_PREFIX_CLAIM_REJECT_MIN,
  REDIS_KEY_PREFIX_RATE_IP_DAY,
  REDIS_KEY_PREFIX_RATE_IP_MIN,
  REDIS_KEY_PREFIX_RATE_LOGIN_MIN,
  REDIS_KEY_PREFIX_SETTING,
  REDIS_KEY_PREFIX_TOKEN,
} from "@/lib/config/constants";
import { getEnv } from "@/lib/config/env";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import { isServedUrl } from "@/lib/rotator/url-hash";
import { mintLinkToken } from "@/lib/security/token";
import { invalidateSettingCache } from "@/lib/settings/read";
import {
  deriveVisitorKey,
  isWellFormedVisitorValue,
  mintVisitorValue,
  parseVisitorCookie,
} from "@/lib/visitor/identity";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

const CHILD_FLAG = "--redis-down";
const CLOSED_REDIS_URL = "redis://127.0.0.1:1";
const IS_CHILD = process.argv.includes(CHILD_FLAG);

if (IS_CHILD) {
  // Re-assigned AFTER loadEnvFile so a .env REDIS_URL can never win: the child's gate
  // settings read and its token verification both see a closed port.
  process.env.REDIS_URL = CLOSED_REDIS_URL;
}

const CLAIM_URL = "http://localhost:3000/api/claim";
const HEX64 = /^[0-9a-f]{64}$/;
const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36";

/**
 * The --redis-down child's client IP. That process talks to a closed port, so the route's
 * limiters degrade and it creates no rate-limit key; it is listed all the same so the parent's
 * by-name deletion covers every IP this probe passes to a route.
 */
const CHILD_IP = "2001:db8::99";

/**
 * D58: every client IP this probe hands to a route, appended at the exact point the IP is
 * created (never recomputed from a prefix scan). The rl:ip:min/day keys the reject traffic
 * creates are deleted by name in cleanup() — measured leak before this change was exactly
 * `rl:ip:day:v6:<prefix>` + `rl:ip:min:v6:<prefix>` for the demo visit.
 */
const PROBE_IPS: string[] = [];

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

type ClaimJson = { status?: string; destinationUrl?: string; thankYouUrl?: string };

function browserHeaders(ip: string, cookieValue?: string): Headers {
  const headers = new Headers({
    "user-agent": BROWSER_UA,
    "accept-language": "en-US,en;q=0.9",
    "sec-fetch-mode": "navigate",
    "x-forwarded-for": ip,
  });
  if (cookieValue !== undefined) {
    headers.set("cookie", `aff_vid=${cookieValue}`);
  }
  return headers;
}

function postClaim(token: string, ip: string, cookieValue: string | null, rawBody?: string): Promise<Response> {
  const headers = cookieValue === null ? browserHeaders(ip) : browserHeaders(ip, cookieValue);
  return claimRoute.POST(
    new Request(CLAIM_URL, {
      method: "POST",
      headers,
      body: rawBody ?? JSON.stringify({ token }),
    }),
  );
}

function isHex64(value: string | null): boolean {
  return value !== null && HEX64.test(value);
}

/** Flips the last base64url character of a segment to a guaranteed different one. */
function flipLast(segment: string): string {
  const last = segment.slice(-1);
  const replacement = last === "A" ? "B" : "A";
  return `${segment.slice(0, -1)}${replacement}`;
}

async function waitReady(): Promise<void> {
  const redis = getRedis();
  if (redis.status === "ready") return;
  await new Promise<void>((done) => {
    const timer = setTimeout(done, 10_000);
    redis.once("ready", () => {
      clearTimeout(timer);
      done();
    });
  });
}

// Promotion state shared with the finally block. Defaults keep the cleanup safe even when
// main() throws before it assigns anything.
let claimIpHash = "";
let demoIpHash = "";
let capIpHash = "";
let g1IpHash = "";
let tokKeysBefore: string[] = [];
let settingKeysBefore: string[] = [];
let originalThankYou: unknown = null;
let hadThankYouRow = false;
const visitorKeysToDelete: string[] = [];

async function setThankYou(value: string): Promise<void> {
  await getPrisma().systemSetting.upsert({
    where: { key: "thankyou_html" },
    create: { key: "thankyou_html", valueJson: value },
    update: { valueJson: value },
  });
  await invalidateSettingCache("thankyou_html");
}

async function countInvalidTokenFor(ipHash: string): Promise<number> {
  return getPrisma().clickLog.count({
    where: { ipHash, isValid: false, rejectReason: RejectReason.INVALID_TOKEN },
  });
}

function countInvalidToken(): Promise<number> {
  return countInvalidTokenFor(claimIpHash);
}

type ChildResult = { status?: number; bodyStatus?: string; delta?: number };

/**
 * The --redis-down child: counts claim-stage rows, POSTs a REAL correctly signed token
 * with a closed-port Redis, and reports status + row delta as one JSON line. It never
 * prints the token, the cookie or the destination.
 */
async function runChild(): Promise<void> {
  const token = process.env.D2_CHILD_TOKEN ?? "";
  const cookieValue = process.env.D2_CHILD_COOKIE ?? "";
  const prisma = getPrisma();

  const before = await prisma.clickLog.count({
    where: { stage: { in: [ClickStage.LANDING_VIEW, ClickStage.REDIRECT] } },
  });

  const res = await postClaim(token, CHILD_IP, cookieValue);
  const body = (await res.json()) as ClaimJson;

  const after = await prisma.clickLog.count({
    where: { stage: { in: [ClickStage.LANDING_VIEW, ClickStage.REDIRECT] } },
  });

  console.log(
    `CHILD_RESULT ${JSON.stringify({ status: res.status, bodyStatus: body.status, delta: after - before })}`,
  );
}

async function cleanup(): Promise<{ claimRejectLeft: number; ipLeft: number }> {
  const prisma = getPrisma();

  try {
    await prisma.clickLog.deleteMany({
      where: { ipHash: { in: [claimIpHash, demoIpHash, capIpHash, g1IpHash] } },
    });
  } catch {
    // Best effort: a cleanup failure must not mask the probe result.
  }

  try {
    if (visitorKeysToDelete.length > 0) {
      await prisma.visitorSession.deleteMany({
        where: { visitorKey: { in: visitorKeysToDelete } },
      });
    }
  } catch {
    // Best effort.
  }

  try {
    if (hadThankYouRow) {
      const value = typeof originalThankYou === "string" ? originalThankYou : "";
      await prisma.systemSetting.upsert({
        where: { key: "thankyou_html" },
        create: { key: "thankyou_html", valueJson: value },
        update: { valueJson: value },
      });
    } else {
      await prisma.systemSetting.deleteMany({ where: { key: "thankyou_html" } });
    }
    await invalidateSettingCache("thankyou_html");
  } catch {
    // Best effort.
  }

  try {
    const redis = getRedis();
    const tokKeys = (await redis.keys(`${REDIS_KEY_PREFIX_TOKEN}*`)).filter(
      (key) => !tokKeysBefore.includes(key),
    );
    if (tokKeys.length > 0) {
      await redis.del(...tokKeys);
    }
    const settingKeys = (await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`)).filter(
      (key) => !settingKeysBefore.includes(key),
    );
    if (settingKeys.length > 0) {
      await redis.del(...settingKeys);
    }
    // The reject budget is a fixed-window counter; leaving it behind would make a second
    // run in the same minute start already spent, so every rl:claim:reject:* key goes.
    // D41: the global key `...:global` is deleted by exact name too (the prefix scan already
    // covers it, but naming it makes cleanup robust against any future prefix change and keeps
    // _probe_d59_gate's pristine-keyspace assertion true).
    const globalRejectKey = `${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}${CLAIM_REJECT_GLOBAL_KEY_PART}`;
    const claimRejectKeys = await redis.keys(`${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}*`);
    const claimOkKeys = await redis.keys(`${REDIS_KEY_PREFIX_CLAIM_OK}*`);
    await redis.del(globalRejectKey, ...claimRejectKeys, ...claimOkKeys);
  } catch {
    // Best effort.
  }

  // D58: delete the rl:ip:min/day keys the reject traffic created, one key per IP the probe
  // passed to a route, built with the exported prefixes and ipRateLimitKeyPart — never a
  // hardcoded rl:ip:* string.
  try {
    const redis = getRedis();
    const ipKeys = PROBE_IPS.flatMap((ip) => {
      const part = ipRateLimitKeyPart(ip);
      return [`${REDIS_KEY_PREFIX_RATE_IP_MIN}${part}`, `${REDIS_KEY_PREFIX_RATE_IP_DAY}${part}`];
    });
    if (ipKeys.length > 0) {
      await redis.del(...ipKeys);
    }
  } catch {
    // Best effort: counted by the ipLeft verification below.
  }

  let ipLeft = -1;
  try {
    const ipKeys = PROBE_IPS.flatMap((ip) => {
      const part = ipRateLimitKeyPart(ip);
      return [`${REDIS_KEY_PREFIX_RATE_IP_MIN}${part}`, `${REDIS_KEY_PREFIX_RATE_IP_DAY}${part}`];
    });
    ipLeft = ipKeys.length === 0 ? 0 : await getRedis().exists(...ipKeys);
  } catch {
    ipLeft = -1;
  }

  // Reported by the caller: any remaining rl:claim:reject:* key is Redis residue that
  // would poison the next run, so it must be zero. Same for rl:ip:min/day keys.
  try {
    const leftover = await getRedis().keys(`${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}*`);
    return { claimRejectLeft: leftover.length, ipLeft };
  } catch {
    return { claimRejectLeft: -1, ipLeft: -1 };
  }
}

async function main(): Promise<void> {
  const prisma = getPrisma();
  const redis = getRedis();
  await waitReady();

  tokKeysBefore = await redis.keys(`${REDIS_KEY_PREFIX_TOKEN}*`);
  settingKeysBefore = await redis.keys(`${REDIS_KEY_PREFIX_SETTING}*`);

  const runId = randomBytes(4).toString("hex");
  const claimIp = `2001:db8:${runId.slice(0, 4)}:${runId.slice(4, 8)}::1`;
  const demoIp = `2001:db8:${runId.slice(0, 4)}:${runId.slice(4, 8)}::2`;
  PROBE_IPS.push(claimIp, demoIp, CHILD_IP);
  claimIpHash = hashIp(claimIp);
  demoIpHash = hashIp(demoIp);

  const valueA = mintVisitorValue();
  const keyA = deriveVisitorKey(valueA);
  const valueB = mintVisitorValue();

  // ------------------------------------------------------------------
  // A1 — route file shape
  // ------------------------------------------------------------------
  const routeSource = readFileSync(resolve("src/app/api/claim/route.ts"), "utf8");
  const exportedNames = Object.keys(claimRoute).sort();
  const expectedNames = ["GET", "POST", "dynamic", "runtime"];
  record(
    exportedNames.join(",") === expectedNames.join(",") &&
      claimRoute.dynamic === "force-dynamic" &&
      claimRoute.runtime === "nodejs" &&
      routeSource.includes('export const dynamic = "force-dynamic"') &&
      routeSource.includes('export const runtime = "nodejs"'),
    "(A1) claim route exists; exports exactly GET and POST; dynamic/runtime declared",
    `exports=${exportedNames.join("|")} dynamic=${String(claimRoute.dynamic)} runtime=${String(claimRoute.runtime)} sourceBytes=${routeSource.length}`,
  );

  // ------------------------------------------------------------------
  // A2 / A3 — thank-you document (default and operator-supplied)
  // ------------------------------------------------------------------
  const thankYouRow = await prisma.systemSetting.findUnique({
    where: { key: "thankyou_html" },
    select: { valueJson: true },
  });
  hadThankYouRow = thankYouRow !== null;
  originalThankYou = thankYouRow === null ? null : thankYouRow.valueJson;

  await setThankYou("");
  const emptyRes = await claimRoute.GET();
  const emptyBody = await emptyRes.text();
  const emptyContentType = emptyRes.headers.get("content-type") ?? "";
  const emptyCsp = emptyRes.headers.get("content-security-policy") ?? "";
  const emptyHeadersOk =
    emptyRes.headers.get("x-content-type-options") === "nosniff" &&
    emptyRes.headers.get("x-frame-options") === "DENY" &&
    emptyRes.headers.get("referrer-policy") === "strict-origin-when-cross-origin" &&
    emptyCsp.includes("default-src 'none'");
  const emptyNoDest =
    !emptyBody.includes("shopee.vn") &&
    !emptyBody.includes("http://") &&
    !emptyBody.includes("https://");
  record(
    emptyRes.status === 200 &&
      emptyContentType.startsWith("text/html") &&
      emptyRes.headers.get("cache-control") === "no-store" &&
      emptyBody.includes("noindex, nofollow") &&
      emptyHeadersOk &&
      emptyNoDest &&
      emptyRes.headers.get("set-cookie") === null,
    "(A2) GET with thankyou_html=\"\" -> 200 text/html no-store, noindex, 4 security headers, no destination, no cookie",
    `status=${emptyRes.status} ct=${emptyContentType} noStore=${emptyRes.headers.get("cache-control")} security=${emptyHeadersOk} noDest=${emptyNoDest} setCookie=${emptyRes.headers.get("set-cookie") !== null}`,
  );

  const marker = `D2-THANKYOU-MARKER-${runId}`;
  await setThankYou(marker);
  const markerRes = await claimRoute.GET();
  const markerBody = await markerRes.text();
  record(
    markerRes.status === 200 && markerBody.includes(marker),
    "(A3) GET with a marker thankyou_html returns the marker verbatim",
    `status=${markerRes.status} markerPresent=${markerBody.includes(marker)} bodyBytes=${markerBody.length}`,
  );
  await setThankYou("");

  // ------------------------------------------------------------------
  // A4–A10 — token redemption paths (require one served link)
  // ------------------------------------------------------------------
  const linkCandidates = await prisma.affiliateLink.findMany({
    where: { isActive: true, archivedAt: null },
    orderBy: { id: "asc" },
    select: {
      id: true,
      campaignId: true,
      destinationUrl: true,
      provider: true,
      role: true,
    },
  });
  const link = linkCandidates.find((candidate) => isServedUrl(candidate.destinationUrl)) ?? null;
  const linkId = link === null ? "probe-d2-missing-link" : link.id;
  const expectedDestination = link === null ? "" : link.destinationUrl;

  const tokenA = await mintLinkToken(linkId, keyA, 90);
  const claimA = await postClaim(tokenA.token, claimIp, valueA);
  const claimAJson = (await claimA.json()) as ClaimJson;

  record(
    link !== null &&
      tokenA.stored === true &&
      claimA.status === 200 &&
      claimAJson.status === "ok" &&
      claimAJson.destinationUrl === expectedDestination &&
      claimA.headers.get("cache-control") === "no-store",
    "(A4) minted token stored, POST with matching cookie -> 200 ok + DB destinationUrl",
    `linkFound=${link !== null} stored=${tokenA.stored} status=${claimA.status} bodyStatus=${String(claimAJson.status)} destMatches=${claimAJson.destinationUrl === expectedDestination} noStore=${claimA.headers.get("cache-control") === "no-store"}`,
  );

  // ------------------------------------------------------------------
  // A5 — exactly +2 valid rows (LANDING_VIEW then REDIRECT)
  // ------------------------------------------------------------------
  const rowsA = await prisma.clickLog.findMany({
    where: {
      ipHash: claimIpHash,
      linkId,
      stage: { in: [ClickStage.LANDING_VIEW, ClickStage.REDIRECT] },
    },
    orderBy: { createdAt: "asc" },
    select: {
      stage: true,
      isValid: true,
      rejectReason: true,
      linkId: true,
      ipHash: true,
      userAgentHash: true,
    },
  });
  const stageSet = rowsA.map((row) => row.stage).sort().join(",");
  const bothStages =
    stageSet === [ClickStage.LANDING_VIEW, ClickStage.REDIRECT].sort().join(",");
  const rowsValid = rowsA.every(
    (row) =>
      row.isValid &&
      row.rejectReason === RejectReason.NONE &&
      row.linkId === linkId &&
      isHex64(row.ipHash) &&
      isHex64(row.userAgentHash),
  );
  record(
    rowsA.length === 2 && bothStages && rowsValid,
    "(A5) successful claim wrote exactly 2 valid rows: LANDING_VIEW + REDIRECT, NONE, linkId, 64-hex hashes",
    `rows=${rowsA.length} stages=${stageSet} valid=${rowsValid} rowStagesInOrder=${rowsA.map((row) => row.stage).join(">")}`,
  );

  // ------------------------------------------------------------------
  // A6 — replay inside the window: same response, no duplicate rows
  // ------------------------------------------------------------------
  const rowsAfterA5 = await prisma.clickLog.count({ where: { ipHash: claimIpHash } });
  const replayRes = await postClaim(tokenA.token, claimIp, valueA);
  const replayBody = await replayRes.text();
  const replayJson = JSON.parse(replayBody) as ClaimJson;
  const rowsAfterA6 = await prisma.clickLog.count({ where: { ipHash: claimIpHash } });
  const alreadyClaimedAfterA6 = await prisma.clickLog.count({
    where: {
      ipHash: claimIpHash,
      stage: ClickStage.REDIRECT,
      isValid: false,
      rejectReason: RejectReason.ALREADY_CLAIMED,
    },
  });
  const expectedSuccessBody = JSON.stringify({ status: "ok", destinationUrl: expectedDestination });
  const replayBodyBytes = Buffer.byteLength(replayBody);
  record(
    replayRes.status === 200 &&
      replayJson.status === "ok" &&
      replayJson.destinationUrl === expectedDestination &&
      replayBody === expectedSuccessBody &&
      rowsAfterA6 - rowsAfterA5 === 0 &&
      alreadyClaimedAfterA6 === 0 &&
      replayBody.includes(expectedDestination) &&
      !replayBody.replace(expectedDestination, "").includes("http://") &&
      !replayBody.replace(expectedDestination, "").includes("https://"),
    "(A6) replay inside window re-serves the same destination with +0 rows",
    `status=${replayRes.status} bodyStatus=${String(replayJson.status)} sameDestination=${replayJson.destinationUrl === expectedDestination} rowDelta=${rowsAfterA6 - rowsAfterA5} alreadyClaimedRows=${alreadyClaimedAfterA6} bodyBytes=${replayBodyBytes}`,
  );

  // ------------------------------------------------------------------
  // A6b — outside the window, consumed remains unavailable
  // ------------------------------------------------------------------
  await redis.del(`${REDIS_KEY_PREFIX_CLAIM_OK}${tokenA.jti}`);
  const rowsBeforeA6b = await prisma.clickLog.count({ where: { ipHash: claimIpHash } });
  const validBeforeA6b = await prisma.clickLog.count({
    where: { ipHash: claimIpHash, isValid: true, rejectReason: RejectReason.NONE },
  });
  const alreadyBeforeA6b = await prisma.clickLog.count({
    where: { ipHash: claimIpHash, stage: ClickStage.REDIRECT, isValid: false, rejectReason: RejectReason.ALREADY_CLAIMED },
  });
  const outsideRes = await postClaim(tokenA.token, claimIp, valueA);
  const outsideJson = (await outsideRes.json()) as ClaimJson;
  const rowsAfterA6b = await prisma.clickLog.count({ where: { ipHash: claimIpHash } });
  const validAfterA6b = await prisma.clickLog.count({
    where: { ipHash: claimIpHash, isValid: true, rejectReason: RejectReason.NONE },
  });
  const alreadyAfterA6b = await prisma.clickLog.count({
    where: { ipHash: claimIpHash, stage: ClickStage.REDIRECT, isValid: false, rejectReason: RejectReason.ALREADY_CLAIMED },
  });
  record(
    outsideRes.status === 200 &&
      outsideJson.status === "unavailable" &&
      outsideJson.thankYouUrl === CLAIM_THANKYOU_PATH &&
      rowsAfterA6b - rowsBeforeA6b === 1 &&
      alreadyAfterA6b - alreadyBeforeA6b === 1 &&
      validAfterA6b - validBeforeA6b === 0,
    "(A6b) replay outside window -> unavailable, +1 ALREADY_CLAIMED, +0 valid rows",
    `status=${outsideRes.status} bodyStatus=${String(outsideJson.status)} rejectDelta=${alreadyAfterA6b - alreadyBeforeA6b} validDelta=${validAfterA6b - validBeforeA6b} rowDelta=${rowsAfterA6b - rowsBeforeA6b}`,
  );

  // ------------------------------------------------------------------
  // A7 — tampered signature
  // ------------------------------------------------------------------
  const tokenB = await mintLinkToken(linkId, keyA, 90);
  const [tokenBPayload = "", tokenBSig = ""] = tokenB.token.split(".");
  const tamperedToken = `${tokenBPayload}.${flipLast(tokenBSig)}`;
  const invalidBeforeA7 = await countInvalidToken();
  const tamperedRes = await postClaim(tamperedToken, claimIp, valueA);
  const tamperedJson = (await tamperedRes.json()) as ClaimJson;
  const invalidAfterA7 = await countInvalidToken();
  record(
    tamperedRes.status === 200 &&
      tamperedJson.status === "unavailable" &&
      invalidAfterA7 - invalidBeforeA7 === 1,
    "(A7) tampered signature -> 200 unavailable, exactly +1 INVALID_TOKEN row",
    `status=${tamperedRes.status} bodyStatus=${String(tamperedJson.status)} invalidRowsDelta=${invalidAfterA7 - invalidBeforeA7}`,
  );

  // ------------------------------------------------------------------
  // A8 — wrong well-formed visitor cookie must NOT consume the token
  // ------------------------------------------------------------------
  const tokenC = await mintLinkToken(linkId, keyA, 90);
  const invalidBeforeA8 = await countInvalidToken();
  const wrongVisitorRes = await postClaim(tokenC.token, claimIp, valueB);
  const wrongVisitorJson = (await wrongVisitorRes.json()) as ClaimJson;
  const invalidAfterA8 = await countInvalidToken();
  const recoverRes = await postClaim(tokenC.token, claimIp, valueA);
  const recoverJson = (await recoverRes.json()) as ClaimJson;
  record(
    wrongVisitorRes.status === 200 &&
      wrongVisitorJson.status === "unavailable" &&
      invalidAfterA8 - invalidBeforeA8 === 1 &&
      recoverRes.status === 200 &&
      recoverJson.status === "ok" &&
      recoverJson.destinationUrl === expectedDestination,
    "(A8) different aff_vid -> unavailable + INVALID_TOKEN, token not consumed (correct cookie still ok)",
    `wrongStatus=${String(wrongVisitorJson.status)} invalidDelta=${invalidAfterA8 - invalidBeforeA8} recoverStatus=${String(recoverJson.status)} destMatches=${recoverJson.destinationUrl === expectedDestination}`,
  );

  // ------------------------------------------------------------------
  // A9 — correctly signed token with exp in the past
  // ------------------------------------------------------------------
  const expiredJti = randomBytes(16).toString("base64url");
  const expiredPayload = {
    jti: expiredJti,
    linkId,
    visitorKey: keyA,
    exp: Math.floor(Date.now() / 1000) - 60,
  };
  const expiredPayloadB64 = Buffer.from(JSON.stringify(expiredPayload), "utf8").toString(
    "base64url",
  );
  const expiredSig = createHmac("sha256", getEnv().LINK_TOKEN_SECRET)
    .update(expiredPayloadB64)
    .digest("base64url");
  const expiredToken = `${expiredPayloadB64}.${expiredSig}`;
  const invalidBeforeA9 = await countInvalidToken();
  const expiredRes = await postClaim(expiredToken, claimIp, valueA);
  const expiredJson = (await expiredRes.json()) as ClaimJson;
  const invalidAfterA9 = await countInvalidToken();
  const expiredKeyExists =
    (await redis.exists(`${REDIS_KEY_PREFIX_TOKEN}${expiredJti}`)) === 1;
  record(
    expiredRes.status === 200 &&
      expiredJson.status === "unavailable" &&
      invalidAfterA9 - invalidBeforeA9 === 1 &&
      !expiredKeyExists,
    "(A9) correctly signed but expired -> 200 unavailable, +1 INVALID_TOKEN row, nothing consumed",
    `status=${expiredRes.status} bodyStatus=${String(expiredJson.status)} invalidDelta=${invalidAfterA9 - invalidBeforeA9} jtiTouched=${expiredKeyExists}`,
  );

  // ------------------------------------------------------------------
  // A10 — Redis unreachable in a SEPARATE process -> degraded: no row, no consumption
  // ------------------------------------------------------------------
  const tokenD = await mintLinkToken(linkId, keyA, 90);
  const childRun = spawnSync(
    process.execPath,
    [
      "--conditions=react-server",
      "--import",
      "tsx",
      resolve(process.argv[1] ?? "log/_probe_claim_d2.ts"),
      CHILD_FLAG,
    ],
    {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REDIS_URL: CLOSED_REDIS_URL,
        D2_CHILD_TOKEN: tokenD.token,
        D2_CHILD_COOKIE: valueA,
      },
      encoding: "utf8",
      timeout: 90_000,
    },
  );
  const childMatch = /CHILD_RESULT (\{.*\})/.exec(childRun.stdout ?? "");
  let childResult: ChildResult | null = null;
  try {
    childResult = childMatch?.[1] === undefined ? null : (JSON.parse(childMatch[1]) as ChildResult);
  } catch {
    childResult = null;
  }
  const notConsumedRes = await postClaim(tokenD.token, claimIp, valueA);
  const notConsumedJson = (await notConsumedRes.json()) as ClaimJson;
  record(
    childRun.status === 0 &&
      childResult !== null &&
      childResult.status === 200 &&
      childResult.bodyStatus === "unavailable" &&
      childResult.delta === 0 &&
      notConsumedJson.status === "ok",
    "(A10) closed-port Redis in a separate process -> 200 unavailable, +0 rows, token still claimable",
    `childExit=${String(childRun.status)} childStatus=${String(childResult?.status)} childBody=${String(childResult?.bodyStatus)} childRowDelta=${String(childResult?.delta)} notConsumed=${notConsumedJson.status === "ok"}`,
  );

  // ------------------------------------------------------------------
  // A11 — no cookie / malformed cookie / malformed body / gate-rejected headers
  // ------------------------------------------------------------------
  const shapedToken = tokenA.token;
  const rowsBeforeA11 = await prisma.clickLog.count({ where: { ipHash: claimIpHash } });

  const missingCookieRes = await postClaim(shapedToken, claimIp, null);
  const missingCookieJson = (await missingCookieRes.json()) as ClaimJson;
  const malformedCookieRes = await postClaim(shapedToken, claimIp, "not-a-valid-cookie-value");
  const malformedCookieJson = (await malformedCookieRes.json()) as ClaimJson;
  const malformedBodyRes = await postClaim(shapedToken, claimIp, valueA, "{");
  const malformedBodyJson = (await malformedBodyRes.json()) as ClaimJson;
  const gateRejectedRes = await claimRoute.POST(
    new Request(CLAIM_URL, {
      method: "POST",
      headers: new Headers({ cookie: `aff_vid=${valueA}` }),
      body: JSON.stringify({ token: shapedToken }),
    }),
  );
  const gateRejectedJson = (await gateRejectedRes.json()) as ClaimJson;
  const rowsAfterA11 = await prisma.clickLog.count({ where: { ipHash: claimIpHash } });

  const allUnavailable =
    missingCookieRes.status === 200 &&
    missingCookieJson.status === "unavailable" &&
    malformedCookieRes.status === 200 &&
    malformedCookieJson.status === "unavailable" &&
    malformedBodyRes.status === 200 &&
    malformedBodyJson.status === "unavailable" &&
    gateRejectedRes.status === 200 &&
    gateRejectedJson.status === "unavailable";
  const noSetCookie =
    missingCookieRes.headers.get("set-cookie") === null &&
    malformedCookieRes.headers.get("set-cookie") === null &&
    malformedBodyRes.headers.get("set-cookie") === null &&
    gateRejectedRes.headers.get("set-cookie") === null;
  record(
    allUnavailable && noSetCookie && rowsAfterA11 === rowsBeforeA11,
    "(A11) missing/malformed cookie, malformed JSON, gate-rejected -> all 200 unavailable, +0 rows, no Set-Cookie",
    `unavailable4=${allUnavailable} noSetCookie=${noSetCookie} rowDelta=${rowsAfterA11 - rowsBeforeA11}`,
  );

  // ------------------------------------------------------------------
  // A12 — visitor pipeline (route 200, URL x2, CSP, 11-key batch including platform split)
  // ------------------------------------------------------------------
  const interstitialSource = readFileSync(resolve("src/app/r/[slug]/route.ts"), "utf8");
  const configSource = readFileSync(resolve("next.config.ts"), "utf8");
  const batchMatch = /getSettings\(\[([\s\S]*?)\]\s*as const\)/.exec(interstitialSource);
  const batchKeys = batchMatch?.[1]?.match(/"[a-z0-9_]+"/g) ?? [];

  const demoLinks = await prisma.affiliateLink.findMany({
    where: { campaign: { slug: "demo" }, isActive: true, archivedAt: null },
    select: { destinationUrl: true },
  });
  const demoRes = await INTERSTITIAL_GET(
    new Request("http://localhost:3000/r/demo", { headers: browserHeaders(demoIp) }),
    { params: Promise.resolve({ slug: "demo" }) },
  );
  const demoBody = await demoRes.text();
  const rawDemoVisitor = parseVisitorCookie(demoRes.headers.get("set-cookie"));
  if (rawDemoVisitor !== null && isWellFormedVisitorValue(rawDemoVisitor)) {
    visitorKeysToDelete.push(deriveVisitorKey(rawDemoVisitor));
  }
  const occurrences = demoLinks.map(({ destinationUrl }) => {
    const prefix = destinationUrl.split("?")[0] ?? destinationUrl;
    return demoBody.split(prefix).length - 1;
  });
  const totalOccurrences = occurrences.reduce((sum, count) => sum + count, 0);
  const maxOccurrences = occurrences.length === 0 ? 0 : Math.max(...occurrences);
  record(
    demoRes.status === 200 &&
      maxOccurrences === 2 &&
      totalOccurrences === 2 &&
      configSource.includes("connect-src 'self'") &&
      !/connect-src[^;]*\*/.test(configSource) &&
      batchKeys.length === 13 &&
      new Set(batchKeys).size === 13 &&
      batchKeys.includes('"geo_routing_mode"') && batchKeys.includes('"hidden_tab_timeout_s"') &&
      batchKeys.some((key) => key === '"platform_split_enabled"'),
    "(A12) /r/demo 200 with destination x2, same-origin claim CSP and 13 distinct settings including platform split, geo and tab timeout",
    `status=${demoRes.status} urlOccurrences=${maxOccurrences} totalOccurrences=${totalOccurrences} connectSameOrigin=${configSource.includes("connect-src 'self'")} connectWildcard=${/connect-src[^;]*\*/.test(configSource)} batchKeys=${batchKeys.length}`,
  );

  // ------------------------------------------------------------------
  // A13 — claim-reject write budget: cap, oracle-freedom, family isolation
  // ------------------------------------------------------------------
  // Fixed TEST-NET-2 address so a SECOND run inside the same minute only passes if the
  // cleanup actually deleted this IP's spent counter.
  const capIp = "198.51.100.250";
  PROBE_IPS.push(capIp);
  capIpHash = hashIp(capIp);
  const capKeyPart = ipRateLimitKeyPart(capIp);
  const capRejectKey = `${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}${capKeyPart}`;

  // Well-shaped but forged: a real token whose payload's FIRST base64url character is
  // swapped. That changes the signed bytes (unlike flipping the trailing character, whose
  // low bits are padding), so the HMAC can never match: guaranteed bad_signature.
  const forgedBase = await mintLinkToken(linkId, keyA, 90);
  const [forgedPayload = "", forgedSig = ""] = forgedBase.token.split(".");
  const swappedFirst = (forgedPayload.slice(0, 1) === "A" ? "B" : "A") + forgedPayload.slice(1);
  const forgedToken = `${swappedFirst}.${forgedSig}`;

  const familyCount = async (prefix: string): Promise<number> =>
    (await redis.keys(`${prefix}*`)).filter((key) => key.includes(capKeyPart)).length;

  const ipMinBefore = await familyCount(REDIS_KEY_PREFIX_RATE_IP_MIN);
  const ipDayBefore = await familyCount(REDIS_KEY_PREFIX_RATE_IP_DAY);
  const loginMinBefore = await familyCount(REDIS_KEY_PREFIX_RATE_LOGIN_MIN);
  const invalidBeforeCap = await countInvalidTokenFor(capIpHash);

  const totalRejects = CLAIM_REJECT_LOG_LIMIT_PER_MIN + 5;
  const statusTally = new Map<number, number>();
  const bodySet = new Set<string>();
  let invalidAtCap: number | null = null;

  for (let i = 1; i <= totalRejects; i += 1) {
    const res = await postClaim(forgedToken, capIp, valueA);
    statusTally.set(res.status, (statusTally.get(res.status) ?? 0) + 1);
    bodySet.add(await res.text());
    if (i === CLAIM_REJECT_LOG_LIMIT_PER_MIN) {
      invalidAtCap = await countInvalidTokenFor(capIpHash);
    }
  }

  const invalidAfterCap = await countInvalidTokenFor(capIpHash);
  const rejectCounterSpent = Number.parseInt((await redis.get(capRejectKey)) ?? "0", 10);
  const statusOnly200 = statusTally.size === 1 && statusTally.get(200) === totalRejects;

  record(
    statusOnly200 && bodySet.size === 1,
    `(A13) ${totalRejects} forged rejects all 200 with one identical body`,
    `status200=${statusTally.get(200) ?? 0}/${totalRejects} distinctBodies=${bodySet.size}`,
  );

  record(
    invalidAfterCap - invalidBeforeCap === CLAIM_REJECT_LOG_LIMIT_PER_MIN &&
      invalidAtCap !== null &&
      invalidAtCap - invalidBeforeCap === CLAIM_REJECT_LOG_LIMIT_PER_MIN &&
      invalidAfterCap - invalidAtCap === 0,
    "(A14) cap: exactly CLAIM_REJECT_LOG_LIMIT_PER_MIN rows; the 5 over-cap add zero",
    `requests=${totalRejects} invalidBefore=${invalidBeforeCap} atCap=${String(invalidAtCap)} after=${invalidAfterCap} delta=${invalidAfterCap - invalidBeforeCap} overCapDelta=${invalidAfterCap - (invalidAtCap ?? 0)} limit=${CLAIM_REJECT_LOG_LIMIT_PER_MIN}`,
  );

  // ------------------------------------------------------------------
  // G1 — D41 global ceiling: a seeded-at-limit global key denies the write.
  // The forged token on a fresh IP would normally write one INVALID_TOKEN row (per-IP allowed,
  // since this IP has spent nothing yet), but the pre-seeded global key (value = limit, short
  // TTL) makes CONSUME_SCRIPT return limit+1 → over limit → denied → 0 rows.
  // ------------------------------------------------------------------
  const g1Ip = "198.51.100.251";
  PROBE_IPS.push(g1Ip);
  g1IpHash = hashIp(g1Ip);
  const globalRejectKey = `${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}${CLAIM_REJECT_GLOBAL_KEY_PART}`;
  const globalExisted = (await redis.exists(globalRejectKey)) === 1;
  const globalPrevValue = globalExisted ? (await redis.get(globalRejectKey)) : null;
  const globalPrevPttl = globalExisted ? await redis.pttl(globalRejectKey) : -2;
  try {
    await redis.set(globalRejectKey, String(CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN), "PX", 60_000);
    const g1RowsBefore = await prisma.clickLog.count({ where: { ipHash: g1IpHash } });
    const g1Res = await postClaim(forgedToken, g1Ip, valueA);
    const g1Body = await g1Res.text();
    const g1RowsAfter = await prisma.clickLog.count({ where: { ipHash: g1IpHash } });
    const g1IpSpent = Number.parseInt(
      (await redis.get(`${REDIS_KEY_PREFIX_CLAIM_REJECT_MIN}${ipRateLimitKeyPart(g1Ip)}`)) ?? "0",
      10,
    );
    record(
      g1Res.status === 200 &&
        g1RowsAfter - g1RowsBefore === 0 &&
        g1IpSpent === 1,
      "(G1) global cap denies the write: rowDelta=0 while per-IP allowed",
      `status=${g1Res.status} rowDelta=${g1RowsAfter - g1RowsBefore} perIpSpent=${g1IpSpent} globalSeeded=${CLAIM_REJECT_LOG_LIMIT_GLOBAL_PER_MIN} bodyBytes=${g1Body.length}`,
    );
  } finally {
    if (globalExisted) {
      if (globalPrevPttl > 0) {
        await redis.set(globalRejectKey, globalPrevValue ?? "0", "PX", globalPrevPttl);
      } else {
        await redis.set(globalRejectKey, globalPrevValue ?? "0");
      }
    } else {
      await redis.del(globalRejectKey);
    }
  }

  record(
    rejectCounterSpent === totalRejects,
    "(A15) reject counter spent on each reject (allowed and suppressed alike)",
    `counter=${rejectCounterSpent} expected=${totalRejects} familyOk=${capRejectKey.startsWith(REDIS_KEY_PREFIX_CLAIM_REJECT_MIN)}`,
  );

  // A junk (non-token-shaped) body must produce the byte-identical blob: no oracle.
  const junkRes = await postClaim("junk", capIp, valueA);
  const junkBody = await junkRes.text();
  const onlyBody = bodySet.size === 1 ? Array.from(bodySet)[0] ?? "" : "";
  record(
    bodySet.size === 1 && junkBody === onlyBody && junkRes.status === 200,
    "(A16) reject body is byte-identical to a junk-body response (no oracle)",
    `distinctRejectBodies=${bodySet.size} junkMatches=${junkBody === onlyBody} body=${onlyBody}`,
  );

  // Success path must be untouched by an exhausted reject budget.
  const tokenSuccess = await mintLinkToken(linkId, keyA, 90);
  const rowsBeforeSuccess = await prisma.clickLog.count({ where: { ipHash: capIpHash } });
  const successRes = await postClaim(tokenSuccess.token, capIp, valueA);
  const successJson = (await successRes.json()) as ClaimJson;
  const rowsAfterSuccess = await prisma.clickLog.count({ where: { ipHash: capIpHash } });
  const validRows = await prisma.clickLog.findMany({
    where: {
      ipHash: capIpHash,
      isValid: true,
      rejectReason: RejectReason.NONE,
      stage: { in: [ClickStage.LANDING_VIEW, ClickStage.REDIRECT] },
    },
    orderBy: { createdAt: "asc" },
    select: { stage: true, isValid: true, rejectReason: true },
  });
  const validStages = validRows.map((row) => row.stage).join(">");
  record(
    successRes.status === 200 &&
      successJson.status === "ok" &&
      successJson.destinationUrl === expectedDestination &&
      rowsAfterSuccess - rowsBeforeSuccess === 2 &&
      validStages === `${ClickStage.LANDING_VIEW}>${ClickStage.REDIRECT}` &&
      validRows.every((row) => row.isValid && row.rejectReason === RejectReason.NONE),
    "(A17) valid claim after cap exhausted -> ok + exactly 2 valid rows (LANDING_VIEW>REDIRECT, NONE)",
    `status=${successRes.status} bodyStatus=${String(successJson.status)} rowDelta=${rowsAfterSuccess - rowsBeforeSuccess} stages=${validStages}`,
  );

  const ipMinAfter = await familyCount(REDIS_KEY_PREFIX_RATE_IP_MIN);
  const ipDayAfter = await familyCount(REDIS_KEY_PREFIX_RATE_IP_DAY);
  const loginMinAfter = await familyCount(REDIS_KEY_PREFIX_RATE_LOGIN_MIN);
  record(
    ipMinAfter === ipMinBefore && ipDayAfter === ipDayBefore && loginMinAfter === loginMinBefore,
    "(A18) reject traffic leaves rl:ip:min:*, rl:ip:day:* and rl:login:min:* untouched",
    `ipMin=${ipMinBefore}->${ipMinAfter} ipDay=${ipDayBefore}->${ipDayAfter} loginMin=${loginMinBefore}->${loginMinAfter}`,
  );
  // A mode change between GET and claim must also affect a replay.
  const geoKey = REDIS_KEY_PREFIX_SETTING + "geo_routing_mode";
  const originalGeo = await redis.get(geoKey);
  const ttl = await redis.pttl(geoKey);
  const fresh = await mintLinkToken(linkId, keyA, 90);
  try {
    await redis.set(geoKey, JSON.stringify("STRICT_LOCAL"), "EX", 10);
    for (const [kind, token] of [["fresh", fresh.token], ["replay", tokenSuccess.token]] as const) {
      const body = await (await postClaim(token, capIp, valueA)).json() as ClaimJson;
      record(body.status === "unavailable" && !body.destinationUrl,
        "strict geo rejects missing country on " + kind, "no destination");
    }
  } finally {
    if (originalGeo !== null && ttl > 0) await redis.set(geoKey, originalGeo, "PX", ttl);
    else if (originalGeo !== null && ttl === -1) await redis.set(geoKey, originalGeo);
    else await redis.del(geoKey);
  }
}

if (IS_CHILD) {
  runChild()
    .catch(() => {
      console.log('CHILD_RESULT {"status":0,"bodyStatus":"threw","delta":-1}');
    })
    .finally(async () => {
      await disconnectRedis();
      await disconnectPrisma();
      process.exit(process.exitCode ?? 0);
    });
} else {
  main()
    .catch((error: unknown) => {
      failed += 1;
      console.log(`FAIL  probe threw: ${error instanceof Error ? error.message : String(error)}`);
    })
    .finally(async () => {
      const cleanupResult = await cleanup().catch(() => ({ claimRejectLeft: -1, ipLeft: -1 }));
      record(
        cleanupResult.claimRejectLeft === 0,
        "(A6) no rl:claim:reject:* key survives cleanup",
        `remainingClaimRejectKeys=${cleanupResult.claimRejectLeft}`,
      );
      record(
        cleanupResult.ipLeft === 0,
        "(A6b) no rl:ip:min/day key for PROBE_IPS survives cleanup",
        `probeIps=${PROBE_IPS.length} remainingIpKeys=${cleanupResult.ipLeft}`,
      );
      console.log("");
      console.log(`TOTAL=${passed + failed} FAILURES=${failed}`);
      if (failed > 0) {
        process.exitCode = 1;
      }
      await disconnectRedis();
      await disconnectPrisma();
      process.exit(process.exitCode ?? 0);
    });
}
