// GĐ-C3-AFF licence free-visit gate — permanent safety contract for the best-effort
// licence-server visit stamp (markFreeVisit). Before this probe the batch had ZERO permanent
// gates: its safety was shown once with a throwaway probe that no longer exists.
//
// Run: npx tsx --conditions=react-server log/_probe_lic_freevisit.ts
//
// ARCHITECTURE — orchestrator + self-spawned mode children.
//   `src/lib/licence/free-visit.ts` reads getEnv() ONCE at module load, and getEnv()/loadEnv()
//   cache for the process lifetime. ONE process can therefore exercise exactly ONE env mode.
//   So this file has two roles selected by the LIC_PROBE_MODE marker:
//     - orchestrator (marker absent): runs the 6 static checks, then spawns a child of ITSELF
//       per mode with a mode-specific LIC_* env, parses each child's final
//       `MODE=<mode> TOTAL=<n> FAILURES=<n>` line, and prints the summed total.
//     - child (marker present): process.loadEnvFile() first, then applies the mode's LIC_*
//       overrides/delete, THEN dynamically imports the module under test (never before). It
//       prints `MODE=<mode> TOTAL=<n> FAILURES=<n>` as its last line.
//   Every markFreeVisit call receives an injected fetchFn (canned Response / rejection): no
//   real network I/O happens and the `example.invalid` host is never resolved. No child opens
//   a Postgres or Redis connection (loadEnvFile only copies .env into process.env).
//
// Exactly 17 checks (P0–P16); TOTAL=17 FAILURES=0 is the expected result. Composition:
//   6 static (P0–P5) + Mode A child (P6–P8 = 3) + Mode B child (P9–P12 = 4) + Mode C child
//   (P13 = 1) + URL_BAD child (P14 = 1) + URL_LOCAL child (P15 = 1) + P16 (aggregated from the
//   SECRET_BLANK and SECRET_SHORT children, ONE combined check) = 6+3+4+1+1+1+1 = 17.
//
// Falsifiability (binding): P6 fails if the no-op guard is removed; P9 fails if the secret
// moves into the URL; P10 fails if the failure log carries the raw token.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

// ---------------------------------------------------------------------------------------
// Shared constants (both roles).
// ---------------------------------------------------------------------------------------
const TEST_SECRET = "probe-lic-secret-0123456789abcdef"; // 33 chars, >= 32, obviously fake
const TEST_URL = "https://lic.example.invalid";
const VALID_TOKEN = "probe-lic-token.abc_123";
const TOKEN_PREFIX_HEX_LENGTH = 8;
const CHILD_TIMEOUT_MS = 120_000;

const ROUTE = "src/app/r/[slug]/route.ts";
const FREE_VISIT = "src/lib/licence/free-visit.ts";
const ENV_FILE = "src/lib/config/env.ts";
const ENV_EXAMPLE = ".env.example";

type Mode = "A" | "B" | "C" | "URL_BAD" | "URL_LOCAL" | "SECRET_BLANK" | "SECRET_SHORT";

const ALL_MODES: readonly Mode[] = [
  "A",
  "B",
  "C",
  "URL_BAD",
  "URL_LOCAL",
  "SECRET_BLANK",
  "SECRET_SHORT",
];

// Summed children map 1:1 to a gate check (A/B/C/URL_BAD/URL_LOCAL). SECRET_BLANK and
// SECRET_SHORT are AGGREGATED into a single P16 check by the orchestrator (the prompt's
// "two children, one combined check"), so their totals are not added to the running sum.
const SUMMED_CHILDREN: readonly Mode[] = ["A", "B", "C", "URL_BAD", "URL_LOCAL"];

function modeOverrides(mode: Mode): Record<string, string> {
  switch (mode) {
    case "A":
      return {}; // both LIC keys deleted -> feature inert
    case "B":
      return { LIC_INTERNAL_SECRET: TEST_SECRET, LIC_INTERNAL_URL: TEST_URL };
    case "C":
      return { LIC_INTERNAL_SECRET: TEST_SECRET }; // secret set, URL deleted
    case "URL_BAD":
      return { LIC_INTERNAL_URL: "http://evil.example.com" }; // http on a non-local host
    case "URL_LOCAL":
      return { LIC_INTERNAL_URL: "http://localhost:9999" }; // http dev exception
    case "SECRET_BLANK":
      return { LIC_INTERNAL_SECRET: "" }; // blank -> undefined
    case "SECRET_SHORT":
      return { LIC_INTERNAL_SECRET: "x".repeat(31) }; // 31 chars, below the 32 minimum
  }
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// ---------------------------------------------------------------------------------------
// Dispatch: marker absent -> orchestrator; marker present -> child.
// ---------------------------------------------------------------------------------------
const MODE_MARKER = process.env.LIC_PROBE_MODE;

if (MODE_MARKER === undefined) {
  runOrchestrator().catch((error: unknown) => {
    console.log(`FAIL  orchestrator threw  [${errMsg(error)}]`);
    console.log("TOTAL=1 FAILURES=1");
    process.exitCode = 1;
  });
} else {
  runChild(MODE_MARKER as Mode).catch((error: unknown) => {
    process.stdout.write(`FAIL  child threw  [${errMsg(error)}]\n`);
    process.stdout.write(`MODE=${MODE_MARKER} TOTAL=1 FAILURES=1\n`);
    process.exitCode = 1;
  });
}

// =======================================================================================
// ORCHESTRATOR
// =======================================================================================
async function runOrchestrator(): Promise<void> {
  let total = 0;
  let failures = 0;

  function record(ok: boolean, label: string, measured: string): void {
    total += 1;
    if (!ok) failures += 1;
    console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
  }

  function readSource(relativePath: string): string {
    return readFileSync(join(process.cwd(), relativePath), "utf8");
  }

  // ---------------------------------------------------------------- static checks (P0–P5)
  const routeSource = readSource(ROUTE);
  const freeVisitSource = readSource(FREE_VISIT);
  const envSource = readSource(ENV_FILE);
  const envExampleSource = readSource(ENV_EXAMPLE);

  // P0 — route imports markFreeVisit and reads the token via searchParams.get("t").
  {
    const hasImport = routeSource.includes(
      'import { markFreeVisit } from "@/lib/licence/free-visit"',
    );
    const readsToken = routeSource.includes('searchParams.get("t")');
    record(hasImport && readsToken, "(P0) route imports markFreeVisit + reads t via searchParams.get", `import=${hasImport} readsT=${readsToken}`);
  }

  // P1 — detached call sits AFTER recordVisitorClick( and BEFORE the render comment.
  {
    const callAnchor = "void markFreeVisit(affiliateToken).catch(() => {})";
    const clickIdx = routeSource.indexOf("recordVisitorClick(");
    const callIdx = routeSource.indexOf(callAnchor);
    const renderIdx = routeSource.indexOf("(l) Render the interstitial");
    const ok = clickIdx !== -1 && callIdx !== -1 && renderIdx !== -1 && clickIdx < callIdx && callIdx < renderIdx;
    record(ok, "(P1) detached void markFreeVisit after recordVisitorClick, before render", `clickIdx=${clickIdx} callIdx=${callIdx} renderIdx=${renderIdx}`);
  }

  // P2 — URL template carries no secret/token; secret only in the header; timeout wired.
  {
    const urlTemplate = "`${baseUrl}/internal/free/visit`";
    const hasUrlTemplate = freeVisitSource.includes(urlTemplate);
    const urlClean =
      !urlTemplate.includes("SECRET") &&
      !urlTemplate.includes("secret") &&
      !urlTemplate.includes("token");
    const secretHeader = freeVisitSource.includes('"x-internal-secret": licenceEnv.LIC_INTERNAL_SECRET');
    const timeoutConst = freeVisitSource.includes("TIMEOUT_MS = 2500");
    const abortWired = freeVisitSource.includes("AbortSignal.timeout(TIMEOUT_MS)");
    record(hasUrlTemplate && urlClean && secretHeader && timeoutConst && abortWired, "(P2) url template clean; secret only in x-internal-secret header; 2500ms abort", `url=${hasUrlTemplate} clean=${urlClean} header=${secretHeader} timeout=${timeoutConst} abort=${abortWired}`);
  }

  // P3 — failure log has exactly event/outcome/status/tokenPrefix; prefix is sha256[:8]; no
  // console.log line interpolates the raw token or the secret value.
  {
    const failureObj = '{ event: "free-visit failed", outcome: "failed", status, tokenPrefix: prefix }';
    const hasFailureObj = freeVisitSource.includes(failureObj);
    const hasHash = freeVisitSource.includes('createHash("sha256")');
    const hasSlice = freeVisitSource.includes(".slice(0, TOKEN_PREFIX_HEX_LENGTH)");
    const prefixConst = freeVisitSource.includes("TOKEN_PREFIX_HEX_LENGTH = 8");
    const logLines = freeVisitSource.split(/\r?\n/).filter((line) => line.includes("console.log"));
    const noRawLeak = logLines.every(
      (line) => !line.includes("${token}") && !line.includes("licenceEnv.LIC_INTERNAL_SECRET"),
    );
    record(hasFailureObj && hasHash && hasSlice && prefixConst && noRawLeak, "(P3) failure log keys exact; tokenPrefix sha256[:8]; no raw token/secret in console.log", `obj=${hasFailureObj} hash=${hasHash} slice=${hasSlice} len=${prefixConst} noLeak=${noRawLeak}`);
  }

  // P4 — both LIC keys optional behind blankToUndefined; URL refine; secret min 32.
  {
    const urlStart = envSource.indexOf("LIC_INTERNAL_URL:");
    const secretStart = envSource.indexOf("LIC_INTERNAL_SECRET:");
    const delayStart = envSource.indexOf("INTERSTITIAL_DELAY_MS:");
    const urlBlock = urlStart >= 0 && secretStart > urlStart ? envSource.slice(urlStart, secretStart) : "";
    const secretBlock = secretStart >= 0 && delayStart > secretStart ? envSource.slice(secretStart, delayStart) : "";
    const urlOptional = urlBlock.includes("blankToUndefined") && urlBlock.includes(".optional()");
    const secretOptional = secretBlock.includes("blankToUndefined") && secretBlock.includes(".optional()");
    const httpsOk = envSource.includes('protocol === "https:"');
    const httpLocalhost =
      envSource.includes('protocol === "http:"') &&
      envSource.includes('hostname === "localhost"') &&
      envSource.includes('hostname === "127.0.0.1"');
    const minConst = envSource.includes("const MIN_SECRET_LENGTH = 32");
    const secretUsesMin = secretBlock.includes("MIN_SECRET_LENGTH");
    record(urlOptional && secretOptional && httpsOk && httpLocalhost && minConst && secretUsesMin, "(P4) LIC keys optional via blankToUndefined; https + http-localhost only; secret min 32", `urlOpt=${urlOptional} secOpt=${secretOptional} https=${httpsOk} httpLocal=${httpLocalhost} min=${minConst} secMin=${secretUsesMin}`);
  }

  // P5 — .env.example declares both keys, secret empty; package.json unchanged (git numstat).
  {
    const hasUrl = envExampleSource.includes("LIC_INTERNAL_URL=https://lic.tdev.ovh");
    const hasEmptySecret = /^LIC_INTERNAL_SECRET=[ \t]*$/m.test(envExampleSource);
    const pkgNumstat = runGit(["diff", "--numstat", "--", "package.json"]);
    const pkgClean = pkgNumstat === "";
    record(hasUrl && hasEmptySecret && pkgClean, "(P5) .env.example declares both keys, secret empty; git numstat package.json empty", `url=${hasUrl} emptySecret=${hasEmptySecret} pkgClean=${pkgClean}`);
  }

  // ---------------------------------------------------------------- child modes
  const parsedByMode = new Map<Mode, { total: number; failures: number; status: number | null }>();

  for (const mode of ALL_MODES) {
    const run = runChildProcess(mode);
    if (run.parsed === null) {
      record(false, `(${mode}) child produced no parseable MODE/TOTAL/FAILURES line`, `status=${run.status === null ? "null" : run.status}`);
      if (run.stderr.trim().length > 0) {
        process.stderr.write(run.stderr);
      }
      parsedByMode.set(mode, { total: 0, failures: 1, status: run.status });
      continue;
    }
    parsedByMode.set(mode, {
      total: run.parsed.total,
      failures: run.parsed.failures,
      status: run.status,
    });
    console.log(`CHILD ${mode} TOTAL=${run.parsed.total} FAILURES=${run.parsed.failures}`);
  }

  // Sum the 1:1 children (A/B/C/URL_BAD/URL_LOCAL). A nonzero exit with a claimed zero-failure
  // TOTAL is still a failure (never a silent skip).
  for (const mode of SUMMED_CHILDREN) {
    const child = parsedByMode.get(mode);
    if (child === undefined) {
      failures += 1;
      continue;
    }
    total += child.total;
    failures += child.failures;
    if (child.status !== 0 && child.failures === 0) {
      failures += 1;
    }
  }

  // P16 — ONE combined check aggregated from the two fresh-process secret children.
  {
    const blank = parsedByMode.get("SECRET_BLANK");
    const short = parsedByMode.get("SECRET_SHORT");
    const blankOk =
      blank !== undefined && blank.status === 0 && blank.failures === 0 && blank.total === 1;
    const shortOk =
      short !== undefined && short.status === 0 && short.failures === 0 && short.total === 1;
    record(
      blankOk && shortOk,
      "(P16) SECRET_BLANK -> LIC_INTERNAL_SECRET undefined; SECRET_SHORT -> EnvValidationError(32)",
      `blankOk=${blankOk} shortOk=${shortOk}`,
    );
  }

  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
}

/** Run `git <args>` from the repo root; returns trimmed stdout, or "" if git is unavailable. */
function runGit(args: readonly string[]): string {
  const candidates = [
    process.env.GIT_EXE,
    "git",
    "C:\\Program Files\\Git\\cmd\\git.exe",
  ].filter((value): value is string => typeof value === "string" && value.length > 0);
  for (const bin of candidates) {
    const result = spawnSync(bin, args, { cwd: process.cwd(), encoding: "utf8" });
    if (!result.error && result.status === 0) {
      return `${result.stdout ?? ""}`.trimEnd();
    }
  }
  return "";
}

type ChildRun = {
  readonly status: number | null;
  readonly parsed: { total: number; failures: number } | null;
  readonly stdout: string;
  readonly stderr: string;
};

/** Spawn a child of THIS file for `mode` with a clean, mode-specific env; parse its verdict. */
function runChildProcess(mode: Mode): ChildRun {
  const scriptPath = resolve(process.argv[1] ?? "log/_probe_lic_freevisit.ts");

  const env: NodeJS.ProcessEnv = { ...process.env };
  delete env.LIC_INTERNAL_URL;
  delete env.LIC_INTERNAL_SECRET;
  Object.assign(env, modeOverrides(mode));
  env.LIC_PROBE_MODE = mode;

  const result = spawnSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", scriptPath],
    { cwd: process.cwd(), env, encoding: "utf8", timeout: CHILD_TIMEOUT_MS },
  );

  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  return { status: result.status, parsed: parseChildVerdict(stdout, mode), stdout, stderr };
}

/** Last `MODE=<mode> TOTAL=<n> FAILURES=<n>` line, or null. */
function parseChildVerdict(
  stdout: string,
  mode: Mode,
): { total: number; failures: number } | null {
  const re = new RegExp(`MODE=${mode} TOTAL=(\\d+) FAILURES=(\\d+)`, "g");
  const all = Array.from(stdout.matchAll(re));
  if (all.length === 0) return null;
  const last = all[all.length - 1];
  if (last === undefined) return null;
  return { total: Number(last[1]), failures: Number(last[2]) };
}

// =======================================================================================
// CHILD
// =======================================================================================
type FetchCall = { readonly input: string; readonly init: RequestInit | undefined };
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type RecordFn = (ok: boolean, label: string, measured: string) => void;

function expectedPrefix(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex").slice(0, TOKEN_PREFIX_HEX_LENGTH);
}

function createRecorder(handler: (call: FetchCall) => Response | Promise<Response>): {
  fetchFn: FetchLike;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchFn: FetchLike = async (input, init) => {
    const call: FetchCall = { input: String(input), init };
    calls.push(call);
    return handler(call);
  };
  return { fetchFn, calls };
}

async function runChild(mode: Mode): Promise<void> {
  // (1) load .env into process.env first (no DB/Redis connection is opened by this).
  try {
    process.loadEnvFile();
  } catch {
    // env already present / no .env file — the required keys are assumed present in process.env
  }

  // (2) Apply THIS mode's LIC_* overrides/delete BEFORE any module under test is imported.
  delete process.env.LIC_INTERNAL_URL;
  delete process.env.LIC_INTERNAL_SECRET;
  const overrides = modeOverrides(mode);
  for (const key of Object.keys(overrides)) {
    process.env[key] = overrides[key] ?? "";
  }

  // (3) Capture the module's structured log lines by swapping console.log; restore in finally.
  const originalLog = console.log;
  const captured: string[] = [];
  console.log = ((...args: unknown[]) => {
    captured.push(args.map((arg) => String(arg)).join(" "));
  }) as unknown as typeof console.log;

  let total = 0;
  let failures = 0;
  function record(ok: boolean, label: string, measured: string): void {
    total += 1;
    if (!ok) failures += 1;
    process.stdout.write(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]\n`);
  }

  try {
    switch (mode) {
      case "A":
        await runModeA(record, captured);
        break;
      case "B":
        await runModeB(record, captured);
        break;
      case "C":
        await runModeC(record, captured);
        break;
      case "URL_BAD":
        await runEnvUrlBad(record);
        break;
      case "URL_LOCAL":
        await runEnvUrlLocal(record);
        break;
      case "SECRET_BLANK":
        await runEnvSecretBlank(record);
        break;
      case "SECRET_SHORT":
        await runEnvSecretShort(record);
        break;
      default:
        record(false, `(unknown mode ${String(mode)})`, "unrecognized LIC_PROBE_MODE");
        break;
    }
  } catch (error: unknown) {
    record(false, `(${mode}) check threw`, errMsg(error));
  } finally {
    console.log = originalLog;
    process.stdout.write(`MODE=${mode} TOTAL=${total} FAILURES=${failures}\n`);
    if (failures > 0) {
      process.exitCode = 1;
    }
  }
}

// Mode A — secret unset: the feature is inert.
async function runModeA(record: RecordFn, captured: string[]): Promise<void> {
  const { markFreeVisit } = await import("@/lib/licence/free-visit");

  // P6 — valid token resolves "skipped" with ZERO fetches (fails if the no-op guard is removed).
  {
    const rec = createRecorder(() => new Response(null, { status: 200 }));
    const result = await markFreeVisit(VALID_TOKEN, rec.fetchFn);
    record(result === "skipped" && rec.calls.length === 0, "(P6) secret unset: valid token -> skipped, 0 fetches", `result=${result} fetches=${rec.calls.length}`);
  }

  // P7 — null / undefined / "" each skipped with 0 fetches.
  {
    const rec = createRecorder(() => new Response(null, { status: 200 }));
    const rNull = await markFreeVisit(null, rec.fetchFn);
    const rUndef = await markFreeVisit(undefined, rec.fetchFn);
    const rEmpty = await markFreeVisit("", rec.fetchFn);
    const ok = rNull === "skipped" && rUndef === "skipped" && rEmpty === "skipped" && rec.calls.length === 0;
    record(ok, "(P7) null/undefined/empty -> skipped, 0 fetches", `null=${rNull} undefined=${rUndef} empty=${rEmpty} fetches=${rec.calls.length}`);
  }

  // P8 — the disabled log appears EXACTLY once and parses to the documented shape.
  {
    const disabledLines = captured.filter((line) => line.includes("free-visit disabled"));
    let parsed: { event?: unknown; reason?: unknown } | null = null;
    try {
      parsed = disabledLines.length === 1 ? (JSON.parse(disabledLines[0] ?? "") as { event?: unknown; reason?: unknown }) : null;
    } catch {
      parsed = null;
    }
    const ok =
      disabledLines.length === 1 &&
      parsed !== null &&
      parsed.event === "free-visit disabled" &&
      parsed.reason === "LIC_INTERNAL_SECRET unset";
    record(ok, "(P8) disabled log appears exactly once with exact shape", `count=${disabledLines.length} event=${String(parsed?.event)} reason=${String(parsed?.reason)}`);
  }
}

// Mode B — secret + URL set: full request contract, injected fetch.
async function runModeB(record: RecordFn, captured: string[]): Promise<void> {
  const { markFreeVisit } = await import("@/lib/licence/free-visit");
  const prefix = expectedPrefix(VALID_TOKEN);

  // P9 — canned 200 -> "ok", exactly one correctly-shaped POST (fails if secret moves to URL).
  {
    const rec = createRecorder(() => new Response(null, { status: 200 }));
    const result = await markFreeVisit(VALID_TOKEN, rec.fetchFn);
    const call = rec.calls[0];
    const headers = (call?.init?.headers ?? {}) as Record<string, string>;
    let bodyToken: unknown = null;
    try {
      bodyToken = call === undefined ? null : (JSON.parse(String(call.init?.body)) as { token?: unknown }).token;
    } catch {
      bodyToken = null;
    }
    const ok =
      result === "ok" &&
      rec.calls.length === 1 &&
      call !== undefined &&
      call.input === `${TEST_URL}/internal/free/visit` &&
      !call.input.includes(TEST_SECRET) &&
      call.init?.method === "POST" &&
      headers["x-internal-secret"] === TEST_SECRET &&
      headers["content-type"] === "application/json" &&
      bodyToken === VALID_TOKEN &&
      call.init?.signal !== undefined &&
      call.init?.signal !== null;
    record(ok, "(P9) 200 -> ok; POST url/header/body/signal exact; secret absent from url", `result=${result} fetches=${rec.calls.length} input=${call?.input ?? "none"} method=${call?.init?.method ?? "none"} secretHeader=${headers["x-internal-secret"] === TEST_SECRET} body=${String(bodyToken)} signal=${call?.init?.signal !== undefined}`);
  }

  // P10 — canned 503 -> "failed"; one failure log with status 503 + independent sha256[:8];
  // the captured output leaks neither the token nor the secret (fails if the log carries token).
  {
    captured.length = 0;
    const rec = createRecorder(() => new Response(null, { status: 503 }));
    let threw = false;
    let result: string | null = null;
    try {
      result = await markFreeVisit(VALID_TOKEN, rec.fetchFn);
    } catch {
      threw = true;
    }
    const failureLines = captured.filter((line) => line.includes("free-visit failed"));
    let parsed: { status?: unknown; tokenPrefix?: unknown } | null = null;
    try {
      parsed = failureLines.length === 1 ? (JSON.parse(failureLines[0] ?? "") as { status?: unknown; tokenPrefix?: unknown }) : null;
    } catch {
      parsed = null;
    }
    const joined = captured.join("\n");
    const ok =
      !threw &&
      result === "failed" &&
      rec.calls.length === 1 &&
      failureLines.length === 1 &&
      parsed !== null &&
      parsed.status === 503 &&
      parsed.tokenPrefix === prefix &&
      !joined.includes(VALID_TOKEN) &&
      !joined.includes(TEST_SECRET);
    record(ok, "(P10) 503 -> failed; one log status=503 prefix=sha256[:8]; no token/secret leak", `threw=${threw} result=${result} lines=${failureLines.length} status=${String(parsed?.status)} prefixMatch=${parsed?.tokenPrefix === prefix} leaks=${joined.includes(VALID_TOKEN) || joined.includes(TEST_SECRET)}`);
  }

  // P11 — fetch rejects with code ECONNREFUSED -> "failed", never throws; log carries code + prefix.
  {
    captured.length = 0;
    const rec = createRecorder(() => {
      throw Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
    });
    let threw = false;
    let result: string | null = null;
    try {
      result = await markFreeVisit(VALID_TOKEN, rec.fetchFn);
    } catch {
      threw = true;
    }
    const failureLines = captured.filter((line) => line.includes("free-visit failed"));
    let parsed: { status?: unknown; tokenPrefix?: unknown } | null = null;
    try {
      parsed = failureLines.length === 1 ? (JSON.parse(failureLines[0] ?? "") as { status?: unknown; tokenPrefix?: unknown }) : null;
    } catch {
      parsed = null;
    }
    const joined = captured.join("\n");
    const ok =
      !threw &&
      result === "failed" &&
      failureLines.length === 1 &&
      parsed !== null &&
      parsed.status === "ECONNREFUSED" &&
      parsed.tokenPrefix === prefix &&
      !joined.includes(VALID_TOKEN) &&
      !joined.includes(TEST_SECRET);
    record(ok, "(P11) ECONNREFUSED -> failed (no throw); log carries code + sha256[:8]", `threw=${threw} result=${result} lines=${failureLines.length} status=${String(parsed?.status)} prefixMatch=${parsed?.tokenPrefix === prefix}`);
  }

  // P12 — invalid token shapes each resolve "skipped" with 0 fetches.
  {
    const rec = createRecorder(() => new Response(null, { status: 200 }));
    const shapes = ["has space", "a".repeat(1025), "tiếng-việt", "a/b"];
    const results: string[] = [];
    for (const token of shapes) {
      results.push(await markFreeVisit(token, rec.fetchFn));
    }
    const ok = results.every((value) => value === "skipped") && rec.calls.length === 0;
    record(ok, "(P12) invalid shapes (space/1025/unicode/slash) -> skipped, 0 fetches", `results=${results.join(",")} fetches=${rec.calls.length}`);
  }
}

// Mode C — secret set, URL unset: a config gap stays silent per request.
async function runModeC(record: RecordFn, captured: string[]): Promise<void> {
  const { markFreeVisit } = await import("@/lib/licence/free-visit");

  // P13 — valid token -> skipped, 0 fetches, ZERO failure logs (silent config gap).
  {
    captured.length = 0;
    const rec = createRecorder(() => new Response(null, { status: 200 }));
    const result = await markFreeVisit(VALID_TOKEN, rec.fetchFn);
    const failureLines = captured.filter((line) => line.includes("free-visit failed"));
    const ok = result === "skipped" && rec.calls.length === 0 && failureLines.length === 0;
    record(ok, "(P13) secret set + url unset -> skipped, 0 fetches, 0 failure logs", `result=${result} fetches=${rec.calls.length} failureLogs=${failureLines.length}`);
  }
}

// Env-validation children — each runs in a fresh process because loadEnv() caches.
async function runEnvUrlBad(record: RecordFn): Promise<void> {
  const envMod = await import("@/lib/config/env");
  let threw = false;
  let isEnvError = false;
  let message = "";
  try {
    envMod.loadEnv();
  } catch (error: unknown) {
    threw = true;
    isEnvError = error instanceof envMod.EnvValidationError;
    message = errMsg(error);
  }
  const ok = threw && isEnvError && message.includes("https");
  record(ok, "(P14) URL_BAD http://evil -> loadEnv throws EnvValidationError mentioning https", `threw=${threw} envError=${isEnvError} hasHttps=${message.includes("https")}`);
}

async function runEnvUrlLocal(record: RecordFn): Promise<void> {
  const envMod = await import("@/lib/config/env");
  let threw = false;
  let url: string | undefined = undefined;
  try {
    const loaded = envMod.loadEnv();
    url = typeof loaded.LIC_INTERNAL_URL === "string" ? loaded.LIC_INTERNAL_URL : undefined;
  } catch {
    threw = true;
  }
  const ok = !threw && url === "http://localhost:9999";
  record(ok, "(P15) URL_LOCAL http://localhost:9999 -> loadEnv accepts and returns it", `threw=${threw} url=${url ?? "none"}`);
}

async function runEnvSecretBlank(record: RecordFn): Promise<void> {
  const envMod = await import("@/lib/config/env");
  let threw = false;
  let isUndefined = false;
  try {
    const loaded = envMod.loadEnv();
    isUndefined = loaded.LIC_INTERNAL_SECRET === undefined;
  } catch {
    threw = true;
  }
  const ok = !threw && isUndefined;
  record(ok, "(P16a) SECRET_BLANK empty -> loadEnv ok, LIC_INTERNAL_SECRET undefined", `threw=${threw} undefined=${isUndefined}`);
}

async function runEnvSecretShort(record: RecordFn): Promise<void> {
  const envMod = await import("@/lib/config/env");
  let threw = false;
  let isEnvError = false;
  let message = "";
  try {
    envMod.loadEnv();
  } catch (error: unknown) {
    threw = true;
    isEnvError = error instanceof envMod.EnvValidationError;
    message = errMsg(error);
  }
  const ok = threw && isEnvError && message.includes("32");
  record(ok, "(P16b) SECRET_SHORT 31 chars -> loadEnv throws EnvValidationError mentioning 32", `threw=${threw} envError=${isEnvError} has32=${message.includes("32")}`);
}
