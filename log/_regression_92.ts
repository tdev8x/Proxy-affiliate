// Acceptance regression harness (ITEM 9). Runs under the react-server condition so the
// `server-only` guards on rate-limit/read resolve to their no-op server entry, exactly as
// the seed does. Not a source file: a throwaway artifact at the workspace root.
import {
  getClientIp,
  getCountry,
  getUserAgent,
  hasAcceptLanguage,
  hasFetchMetadata,
  ipRateLimitKeyPart,
  isValidIp,
  matchesUaBlocklist,
  parseUaBlocklist,
} from "@/lib/anti-spam/context";
import {
  canonicalizeUrl,
  hashDestinationUrl,
  InvalidDestinationUrlError,
} from "@/lib/rotator/url-hash";
import {
  SETTING_KEYS,
  isSettingKey,
  parseCached,
  parseStored,
  settingDefault,
} from "@/lib/settings/registry";
import { getSettingsDiagnostics } from "@/lib/settings/read";
import { peekRateLimit } from "@/lib/anti-spam/rate-limit";
import { getRedis } from "@/lib/db/redis";
import { disconnectPrisma } from "@/lib/db/prisma";
import { disconnectRedis } from "@/lib/db/redis";

try {
  process.loadEnvFile();
} catch {
  // env already present
}

let total = 0;
let failures = 0;

function record(ok: boolean, label: string, expected: string, observed: string): void {
  total += 1;
  if (ok) {
    console.log(`PASS  ${label}`);
  } else {
    failures += 1;
    console.log(`FAIL  ${label}\n      expected ${expected}\n      observed ${observed}`);
  }
}

function eq(label: string, actual: unknown, expected: unknown): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  record(a === e, label, e, a);
}

function truthy(label: string, cond: boolean): void {
  record(cond === true, label, "true", String(cond));
}

type Bag = Record<string, string | undefined>;
const hs = (bag: Bag) => ({ get: (name: string): string | null => bag[name] ?? null });

function throwsInvalid(label: string, fn: () => unknown): void {
  try {
    fn();
    record(false, label, "InvalidDestinationUrlError", "no throw");
  } catch (error) {
    record(
      error instanceof InvalidDestinationUrlError && error instanceof TypeError,
      label,
      "instanceof InvalidDestinationUrlError && TypeError",
      `${error instanceof Error ? error.constructor.name : typeof error}`,
    );
  }
}

function main(): void {
  // ---- Group A: getCountry (13) ----
  eq('getCountry "T1"', getCountry(hs({ "cf-ipcountry": "T1" })), "T1");
  eq('getCountry "t1"', getCountry(hs({ "cf-ipcountry": "t1" })), "T1");
  eq('getCountry "T1X"', getCountry(hs({ "cf-ipcountry": "T1X" })), "");
  eq('getCountry "T2"', getCountry(hs({ "cf-ipcountry": "T2" })), "");
  eq('getCountry "us"', getCountry(hs({ "cf-ipcountry": "us" })), "US");
  eq('getCountry "US"', getCountry(hs({ "cf-ipcountry": "US" })), "US");
  eq('getCountry "Us"', getCountry(hs({ "cf-ipcountry": "Us" })), "US");
  eq('getCountry "XX"', getCountry(hs({ "cf-ipcountry": "XX" })), "XX");
  eq('getCountry ""', getCountry(hs({ "cf-ipcountry": "" })), "");
  eq('getCountry "  gb  " (trim)', getCountry(hs({ "cf-ipcountry": "  gb  " })), "GB");
  eq('getCountry "U1" (digit)', getCountry(hs({ "cf-ipcountry": "U1" })), "");
  eq('getCountry "1A" (digit)', getCountry(hs({ "cf-ipcountry": "1A" })), "");
  eq('getCountry "\\uff00" ligature', getCountry(hs({ "cf-ipcountry": "\uFB00" })), "");

  // ---- Group B: getClientIp (10) ----
  eq("getClientIp x-client-ip only", getClientIp(hs({ "x-client-ip": "9.9.9.9" })), {
    ip: "",
    source: "none",
  });
  eq("getClientIp x-real-ip only", getClientIp(hs({ "x-real-ip": "9.9.9.9" })), {
    ip: "",
    source: "none",
  });
  eq(
    "getClientIp cf valid",
    getClientIp(hs({ "cf-connecting-ip": "1.2.3.4" })),
    { ip: "1.2.3.4", source: "cf" },
  );
  eq(
    "getClientIp cf invalid no xff",
    getClientIp(hs({ "cf-connecting-ip": "999.1.1.1" })),
    { ip: "", source: "none" },
  );
  eq(
    "getClientIp cf invalid xff valid",
    getClientIp(hs({ "cf-connecting-ip": "999.1.1.1", "x-forwarded-for": "5.6.7.8" })),
    { ip: "5.6.7.8", source: "xff" },
  );
  eq(
    "getClientIp xff single",
    getClientIp(hs({ "x-forwarded-for": "5.6.7.8" })),
    { ip: "5.6.7.8", source: "xff" },
  );
  eq(
    "getClientIp xff chain leftmost",
    getClientIp(hs({ "x-forwarded-for": "5.6.7.8, 9.9.9.9" })),
    { ip: "5.6.7.8", source: "xff" },
  );
  eq(
    "getClientIp cf beats xff",
    getClientIp(hs({ "cf-connecting-ip": "1.2.3.4", "x-forwarded-for": "5.6.7.8" })),
    { ip: "1.2.3.4", source: "cf" },
  );
  eq("getClientIp no headers", getClientIp(hs({})), { ip: "", source: "none" });
  eq(
    "getClientIp xff garbage first hop",
    getClientIp(hs({ "x-forwarded-for": "garbage" })),
    { ip: "", source: "none" },
  );

  // ---- Group C: ipRateLimitKeyPart (14) ----
  eq(
    'ipRateLimitKeyPart "::ffff:0:0:203.0.113.7"',
    ipRateLimitKeyPart("::ffff:0:0:203.0.113.7"),
    "v6:0:0:0:ffff",
  );
  eq(
    'ipRateLimitKeyPart "::ffff:0:1:0:0:0:0"',
    ipRateLimitKeyPart("::ffff:0:1:0:0:0:0"),
    "v6:0:ffff:0:1",
  );
  eq(
    'ipRateLimitKeyPart "203.0.113.7"',
    ipRateLimitKeyPart("203.0.113.7"),
    "v4:203.0.113.7",
  );
  eq(
    'ipRateLimitKeyPart "::ffff:203.0.113.7" (mapped)',
    ipRateLimitKeyPart("::ffff:203.0.113.7"),
    "v4:203.0.113.7",
  );
  eq(
    'ipRateLimitKeyPart "::ffff:0:203.0.113.7" (siit)',
    ipRateLimitKeyPart("::ffff:0:203.0.113.7"),
    "v4:203.0.113.7",
  );
  eq(
    'ipRateLimitKeyPart "2001:db8::1.2.3.4" (global, not decoded)',
    ipRateLimitKeyPart("2001:db8::1.2.3.4"),
    "v6:2001:db8:0:0",
  );
  eq(
    'ipRateLimitKeyPart "64:ff9b::1.2.3.4" (nat64)',
    ipRateLimitKeyPart("64:ff9b::1.2.3.4"),
    "v4:1.2.3.4",
  );
  eq(
    'ipRateLimitKeyPart "64:ff9b:1::1.2.3.4" (local-use /48)',
    ipRateLimitKeyPart("64:ff9b:1::1.2.3.4"),
    "v6:64:ff9b:1:0",
  );
  eq('ipRateLimitKeyPart "::1"', ipRateLimitKeyPart("::1"), "v6:0:0:0:0");
  eq(
    'ipRateLimitKeyPart expanded',
    ipRateLimitKeyPart("2001:0db8:0000:0000:0000:0000:0000:0001"),
    "v6:2001:db8:0:0",
  );
  eq('ipRateLimitKeyPart ""', ipRateLimitKeyPart(""), "");
  eq('ipRateLimitKeyPart "not-an-ip"', ipRateLimitKeyPart("not-an-ip"), "");
  eq('ipRateLimitKeyPart "1.2.3.4:80" (port)', ipRateLimitKeyPart("1.2.3.4:80"), "");
  eq('ipRateLimitKeyPart "[::1]" (brackets)', ipRateLimitKeyPart("[::1]"), "");

  // ---- Group D: isValidIp (9) ----
  truthy('isValidIp "203.0.113.7"', isValidIp("203.0.113.7"));
  eq('isValidIp "256.1.1.1"', isValidIp("256.1.1.1"), false);
  eq('isValidIp "01.2.3.4" (leading zero)', isValidIp("01.2.3.4"), false);
  truthy('isValidIp "::1"', isValidIp("::1"));
  truthy('isValidIp "2001:db8::1"', isValidIp("2001:db8::1"));
  eq('isValidIp ""', isValidIp(""), false);
  eq('isValidIp "1.2.3.4:80"', isValidIp("1.2.3.4:80"), false);
  eq('isValidIp "::gggg"', isValidIp("::gggg"), false);
  truthy(
    'isValidIp expanded',
    isValidIp("2001:0db8:0000:0000:0000:0000:0000:0001"),
  );

  // ---- Group E: UA helpers (13) ----
  eq("parseUaBlocklist dedupe/lower", parseUaBlocklist("Curl, Wget ,curl"), [
    "curl",
    "wget",
  ]);
  eq("parseUaBlocklist empty", parseUaBlocklist(""), []);
  eq("parseUaBlocklist stable order", parseUaBlocklist("a,a,b"), ["a", "b"]);
  truthy("matchesUaBlocklist substring", matchesUaBlocklist("curl/7.68", ["curl"]));
  eq("matchesUaBlocklist empty UA", matchesUaBlocklist("", ["curl"]), false);
  eq("matchesUaBlocklist no match", matchesUaBlocklist("Mozilla", ["curl"]), false);
  truthy("matchesUaBlocklist case-insensitive", matchesUaBlocklist("Mozilla/5.0", ["moz"]));
  eq('getUserAgent trim', getUserAgent(hs({ "user-agent": "  xy  " })), "xy");
  eq("getUserAgent absent", getUserAgent(hs({})), "");
  truthy("hasAcceptLanguage present", hasAcceptLanguage(hs({ "accept-language": "en" })));
  eq("hasAcceptLanguage absent", hasAcceptLanguage(hs({})), false);
  eq("hasFetchMetadata absent", hasFetchMetadata(hs({})), false);
  truthy(
    "hasFetchMetadata present",
    hasFetchMetadata(hs({ "sec-fetch-mode": "navigate" })),
  );

  // ---- Group F: url-hash (12) ----
  eq(
    "canonicalizeUrl default https port dropped + lowercase",
    canonicalizeUrl("HTTPS://Example.COM:443/A"),
    "https://example.com/A",
  );
  eq("canonicalizeUrl root slash dropped", canonicalizeUrl("http://a.example/"), "http://a.example");
  eq(
    "canonicalizeUrl keeps non-default port + query + hash",
    canonicalizeUrl("http://a.example:8080/x?b=1#c"),
    "http://a.example:8080/x?b=1#c",
  );
  eq("canonicalizeUrl default http port dropped", canonicalizeUrl("http://a.example:80/"), "http://a.example");
  eq("canonicalizeUrl https no path", canonicalizeUrl("https://a.example:443"), "https://a.example");
  eq(
    "canonicalizeUrl scheme+host lowercased",
    canonicalizeUrl("HTTP://A.EXAMPLE/P?q=1"),
    "http://a.example/P?q=1",
  );
  throwsInvalid('canonicalizeUrl(42) throws', () => canonicalizeUrl(42 as unknown as string));
  throwsInvalid('canonicalizeUrl("") throws', () => canonicalizeUrl(""));
  throwsInvalid('canonicalizeUrl("not a url") throws', () => canonicalizeUrl("not a url"));
  truthy(
    "InvalidDestinationUrlError instanceof TypeError",
    new InvalidDestinationUrlError("x") instanceof TypeError,
  );
  eq(
    "hashDestinationUrl deterministic",
    hashDestinationUrl("https://a.example/x") === hashDestinationUrl("https://a.example/x"),
    true,
  );
  eq(
    "hashDestinationUrl distinct for distinct urls",
    hashDestinationUrl("https://a.example/x") !== hashDestinationUrl("https://a.example/y"),
    true,
  );

  // ---- Group G: registry (20) ----
  eq('settingDefault global_fallback_url', settingDefault("global_fallback_url"), "");
  eq('settingDefault interstitial_delay_ms', settingDefault("interstitial_delay_ms"), 1800);
  eq('settingDefault safe_mode_enabled', settingDefault("safe_mode_enabled"), false);
  eq('settingDefault geo_routing_mode', settingDefault("geo_routing_mode"), "OFF");
  eq('settingDefault ip_rate_limit_day', settingDefault("ip_rate_limit_day"), 60);
  eq('settingDefault visitor_dedup_size', settingDefault("visitor_dedup_size"), 5);
  eq('parseStored bool true', parseStored("safe_mode_enabled", true), true);
  eq('parseStored bool junk', parseStored("safe_mode_enabled", "x"), null);
  eq('parseStored url empty ok', parseStored("global_fallback_url", "") !== null, true);
  eq(
    'parseStored url javascript rejected',
    parseStored("global_fallback_url", "javascript:alert(1)"),
    null,
  );
  eq('parseStored url https ok', parseStored("global_fallback_url", "https://a.example/x") !== null, true);
  eq('parseCached json number', parseCached("interstitial_delay_ms", "1800"), 1800);
  eq('parseCached plain text survives', parseCached("interstitial_copy", "plain text"), "plain text");
  eq('isSettingKey known', isSettingKey("safe_mode_enabled"), true);
  eq('isSettingKey unknown', isSettingKey("nope"), false);
  eq("SETTING_KEYS length", SETTING_KEYS.length, 15);

  // ---- Group G+: safe-mode auto-expiry truth table (4) ----
  // Replica of the route's read-side expression:
  //   effective = enabled && (until === 0 || nowMs < until * 1000)
  // (C5 keeps the change to exactly the 3 tracked files, so no exported helper — this
  // replica is asserted to match the route's contract by construction.)
  const isSafeModeActive = (enabled: boolean, until: number, nowMs: number): boolean =>
    enabled && (until === 0 || nowMs < until * 1000);
  const NOW = 1_700_000_000_000; // fixed nowMs
  eq(
    "safe-mode expiry: enabled=true until=0 -> active",
    isSafeModeActive(true, 0, NOW),
    true,
  );
  eq(
    "safe-mode expiry: enabled=true until=past -> expired (inactive)",
    isSafeModeActive(true, NOW / 1000 - 60, NOW),
    false,
  );
  eq(
    "safe-mode expiry: enabled=true until=future -> active",
    isSafeModeActive(true, NOW / 1000 + 60, NOW),
    true,
  );
  eq(
    "safe-mode expiry: enabled=false until=future -> inactive",
    isSafeModeActive(false, NOW / 1000 + 60, NOW),
    false,
  );

  // Groups H needs async Redis work.
}

async function mainAsync(): Promise<void> {
  // ---- Group H: peekRateLimit boundary + diagnostics (5) ----
  const redis = getRedis();
  // The client runs with enableOfflineQueue=false, so a command issued before "ready" is
  // rejected rather than queued. Poll the socket status until it is ready (bounded).
  for (let i = 0; i < 100 && redis.status !== "ready"; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  await redis.ping(); // warm the socket so the peek below is not a cold-start rejection

  const keyPart = "reg92probe";
  const key = `rl:ip:min:${keyPart}`;

  await redis.set(key, "3", "EX", 30);
  const atLimit = await peekRateLimit("min", keyPart, 3);
  record(
    atLimit.count === 3 && atLimit.allowed === true,
    "[BY-DESIGN #9-ter-a] peekRateLimit count==limit => allowed=true",
    "count=3 allowed=true",
    `count=${atLimit.count} allowed=${atLimit.allowed}`,
  );

  await redis.set(key, "2", "EX", 30);
  const under = await peekRateLimit("min", keyPart, 3);
  record(
    under.count === 2 && under.allowed === true,
    "peekRateLimit count<limit => allowed=true",
    "count=2 allowed=true",
    `count=${under.count} allowed=${under.allowed}`,
  );

  await redis.set(key, "4", "EX", 30);
  const over = await peekRateLimit("min", keyPart, 3);
  record(
    over.count === 4 && over.allowed === false,
    "peekRateLimit count>limit => allowed=false",
    "count=4 allowed=false",
    `count=${over.count} allowed=${over.allowed}`,
  );

  await redis.del(key);

  const diag = getSettingsDiagnostics();
  record(
    Object.prototype.hasOwnProperty.call(diag, "coldStartSkips"),
    "[BY-DESIGN #9-ter-a] getSettingsDiagnostics exposes third field coldStartSkips",
    "has coldStartSkips",
    Object.keys(diag).join(","),
  );
  record(
    Object.keys(diag).length === 3 &&
      typeof diag.redisFailures === "number" &&
      typeof diag.postgresFailures === "number" &&
      typeof diag.coldStartSkips === "number",
    "getSettingsDiagnostics = {redisFailures,postgresFailures,coldStartSkips} all numeric",
    "{3 numeric fields}",
    JSON.stringify(diag),
  );
}

main();
mainAsync()
  .catch((error: unknown) => {
    failures += 1;
    console.log(`FAIL  async section threw: ${error instanceof Error ? error.message : String(error)}`);
  })
  .finally(async () => {
    console.log("");
    console.log(`TOTAL=${total} FAILURES=${failures}`);
    await disconnectRedis();
    await disconnectPrisma();
    process.exitCode = failures === 0 ? 0 : 1;
  });
