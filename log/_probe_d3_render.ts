// D3.1 — token-render harness. Pure renderer checks only (no DB/Redis/network). Run:
//   npx tsx --conditions=react-server log/_probe_d3_render.ts
import { createHash } from "node:crypto";
import { createContext, runInContext } from "node:vm";

import { renderInterstitial } from "@/lib/rotator/render";

let total = 0;
let failures = 0;

function check(label: string, ok: boolean, detail: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  ${detail}`);
}

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

const DIRECT_FILLED_EXPECTED_BYTES = 1218;
const DIRECT_FILLED_EXPECTED_SHA = "6c3e4e23afe959b0ed2703d8b9a8ac263af58b6e92b8a358e1b66a5c9d5f55f8";
const DIRECT_DEFAULTS_EXPECTED_BYTES = 1142;
const DIRECT_DEFAULTS_EXPECTED_SHA = "2333925b8c3e115ccfc47aef791a06811ca57ede7d15f39e52f5ee68ec90f6c6";

// ---------------------------------------------------------------------------
// 1 + 2 — direct mode stays byte-identical (mode omitted == mode:"direct")
// ---------------------------------------------------------------------------
const directFilled = renderInterstitial({
  destinationUrl: "https://example.com/offer?a=1&b=2",
  delayMs: 1800,
  copy: "You are being redirected to the offer.",
  title: "Redirecting...",
});
const filledBytes = directFilled.length;
const filledSha = sha256(directFilled);
check(
  "direct filled (mode omitted) bytes+sha",
  filledBytes === DIRECT_FILLED_EXPECTED_BYTES && filledSha === DIRECT_FILLED_EXPECTED_SHA,
  `bytes=${filledBytes} (expect ${DIRECT_FILLED_EXPECTED_BYTES}) sha=${filledSha} (expect ${DIRECT_FILLED_EXPECTED_SHA})`,
);

const directDefaults = renderInterstitial({
  destinationUrl: "https://example.com/x",
  delayMs: 0,
  copy: "",
  title: "",
});
const defaultsBytes = directDefaults.length;
const defaultsSha = sha256(directDefaults);
check(
  "direct defaults bytes+sha",
  defaultsBytes === DIRECT_DEFAULTS_EXPECTED_BYTES && defaultsSha === DIRECT_DEFAULTS_EXPECTED_SHA,
  `bytes=${defaultsBytes} (expect ${DIRECT_DEFAULTS_EXPECTED_BYTES}) sha=${defaultsSha} (expect ${DIRECT_DEFAULTS_EXPECTED_SHA})`,
);

check(
  "direct explicit mode stays byte-identical to mode omitted",
  renderInterstitial({
    mode: "direct",
    destinationUrl: "https://example.com/x",
    delayMs: 0,
    copy: "",
    title: "",
  }) === directDefaults,
  "explicit === omitted",
);

// ---------------------------------------------------------------------------
// 3 — hostile token cannot break out of the inline script
// ---------------------------------------------------------------------------
const hostileToken = `"><script>alert(1)</script>`;
const tokenDoc = renderInterstitial({
  mode: "token",
  token: hostileToken,
  claimPath: "/api/claim",
  delayMs: 1800,
  copy: "You are being redirected to the offer.",
  title: "Redirecting...",
});
const scriptBody = tokenDoc.slice(tokenDoc.indexOf("<script>") + "<script>".length, tokenDoc.indexOf("</script>"));

const rawAlert = /<script>\s*alert\(1\)/.test(tokenDoc) || scriptBody.includes("<script>alert(1)");
const scriptBreakout = scriptBody.includes("</script>");
// The token must appear only as an escaped JavaScript string literal.
const escapedTokenLiteral = JSON.stringify(hostileToken)
  .replace(/</g, "\\u003c")
  .replace(/>/g, "\\u003e")
  .replace(/&/g, "\\u0026");
const tokenAsLiteral = scriptBody.includes(`var token = ${escapedTokenLiteral};`);
check(
  "token mode (hostile token) no raw script injection",
  !rawAlert && !scriptBreakout && tokenAsLiteral,
  `rawAlert=${rawAlert} scriptBreakout=${scriptBreakout} tokenAsLiteral=${tokenAsLiteral}`,
);

// ---------------------------------------------------------------------------
// 4 — token document carries no destination and keeps the safety floor
// ---------------------------------------------------------------------------
const cleanTokenDoc = renderInterstitial({
  mode: "token",
  token: "opaque.token.value",
  claimPath: "/api/claim",
  delayMs: 0,
  copy: "You are being redirected to the offer.",
  title: "Redirecting...",
});
const forbidden = ['href="http', "https://", "http://", "var target =", "destinationUrl"];
const forbiddenHits = forbidden.filter((needle) => cleanTokenDoc.includes(needle));
const required = [
  'referrer" content="origin"',
  "noindex, nofollow",
  "location.replace",
  '<button type="button"',
  "Continue to the offer",
];
const requiredMissing = required.filter((needle) => !cleanTokenDoc.includes(needle));
check(
  "token mode has no destination, keeps referrer/robots/replace/button",
  forbiddenHits.length === 0 && requiredMissing.length === 0,
  `forbiddenHits=[${forbiddenHits.join(",")}] requiredMissing=[${requiredMissing.join(",")}]`,
);

// ---------------------------------------------------------------------------
// 5 — emitted script performs the claim fetch with a bounded attempt guard
// ---------------------------------------------------------------------------
const cleanScript = cleanTokenDoc.slice(
  cleanTokenDoc.indexOf("<script>") + "<script>".length,
  cleanTokenDoc.indexOf("</script>"),
);
const scriptRequired = [
  "fetch(",
  "POST",
  "same-origin",
  'JSON.stringify({ token: token })',
  "credentials:",
  "attempts >= 2",
  "button.disabled = true",
];
const scriptMissing = scriptRequired.filter((needle) => !cleanScript.includes(needle));
check(
  "token script posts token to claimPath with one-shot guard",
  scriptMissing.length === 0 && !cleanScript.includes("setInterval"),
  `scriptMissing=[${scriptMissing.join(",")}] hasSetInterval=${cleanScript.includes("setInterval")}`,
);

// ---------------------------------------------------------------------------
// 6–10 — the emitted token script, executed for real in node:vm against a mocked
// browser and a single-use claim endpoint. Substring checks cannot see a late loser
// overwriting a released destination; these scenarios can.
// ---------------------------------------------------------------------------
const MERCHANT = "https://merchant.example/offer";
const THANKYOU = "/api/claim";

const SCENARIOS = ["auto", "one-click", "double-click", "triple-click", "timer+click"] as const;
type ScenarioName = (typeof SCENARIOS)[number];
const RACING: readonly ScenarioName[] = ["double-click", "triple-click", "timer+click"];

type ClickEvent = { preventDefault: () => void };
type ClickHandler = (event: ClickEvent) => void;
type MockResponse = { ok: boolean; json: () => Promise<Record<string, unknown>> };

const runtimeDoc = renderInterstitial({
  mode: "token",
  token: "opaque.token.value",
  claimPath: THANKYOU,
  delayMs: 1800,
  copy: "",
  title: "",
});
const runtimeMatch = /<script>([\s\S]*?)<\/script>/.exec(runtimeDoc);
const runtimeSource = runtimeMatch && runtimeMatch[1] ? runtimeMatch[1] : "";

async function flushQueue(pending: Array<() => void>): Promise<void> {
  for (let round = 0; round < 2; round += 1) {
    const ready = pending.splice(0, pending.length);
    for (const settle of ready) settle();
    await new Promise<void>((done) => {
      setTimeout(done, 0);
    });
  }
}

async function runScenario(name: ScenarioName): Promise<void> {
  const navigations: string[] = [];
  const timers: Array<() => void> = [];
  const pending: Array<() => void> = [];
  const handlerRef: { current: ClickHandler | null } = { current: null };
  let posts = 0;

  const button = {
    disabled: false,
    addEventListener(type: string, handler: ClickHandler): void {
      if (type === "click") handlerRef.current = handler;
    },
  };

  const sandbox: Record<string, unknown> = {
    window: {
      location: {
        replace(url: string): void {
          navigations.push(url);
        },
      },
    },
    document: {
      getElementById(id: string): unknown {
        return id === "continue-offer" ? button : null;
      },
    },
    setTimeout(callback: () => void): number {
      timers.push(callback);
      return timers.length;
    },
    fetch(): Promise<MockResponse> {
      posts += 1;
      const ordinal = posts;
      return new Promise<MockResponse>((resolve) => {
        pending.push(() => {
          resolve(
            ordinal === 1
              ? { ok: true, json: async () => ({ status: "ok", destinationUrl: MERCHANT }) }
              : {
                  ok: true,
                  json: async () => ({ status: "unavailable", thankYouUrl: THANKYOU }),
                },
          );
        });
      });
    },
  };

  createContext(sandbox);
  runInContext(runtimeSource, sandbox);

  const fireTimer = (): void => {
    const queued = timers.splice(0, timers.length);
    for (const callback of queued) callback();
  };
  const fireClick = (): void => {
    const handler = handlerRef.current;
    if (!handler) throw new Error("no click handler registered");
    handler({ preventDefault: () => undefined });
  };

  if (name === "auto") {
    fireTimer();
  } else if (name === "one-click") {
    fireClick();
  } else if (name === "double-click") {
    fireClick();
    fireClick();
  } else if (name === "triple-click") {
    fireClick();
    fireClick();
    fireClick();
  } else {
    fireClick();
    fireTimer();
  }

  await flushQueue(pending);

  const finalNav = navigations.length > 0 ? navigations[navigations.length - 1] : "";
  const merchantHits = navigations.filter((url) => url === MERCHANT).length;
  const lost = navigations.includes(MERCHANT) && finalNav === THANKYOU;
  const racing = RACING.includes(name);
  check(
    `vm scenario ${name}`,
    finalNav === MERCHANT && !lost && (!racing || merchantHits === 1),
    `navigations=[${navigations.join(",")}] final=${finalNav} lost=${lost} merchantHits=${merchantHits}`,
  );
}

function tabHarness(mode: "token" | "direct", initiallyHidden = false, delayMs = 1800, lifetimeMs = 90000) {
  const base = { delayMs, hiddenTimeoutSeconds: 5, copy: "", title: "" };
  const html = renderInterstitial(mode === "token"
    ? { ...base, mode, token: "opaque", claimPath: THANKYOU, lifetimeMs }
    : { ...base, mode, destinationUrl: MERCHANT });
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
  if (!script) throw new Error("Missing interstitial script");
  if (mode === "token" && html.includes(MERCHANT)) throw new Error("Embedded destination");
  let now = 0, posts = 0;
  let onVisibility = () => {};
  let onClick: ClickHandler = () => {};
  const pending: Array<() => void> = [];
  const nav: string[] = [];
  const timers = new Map<number, { at: number; fire: () => void }>();
  let id = 0;
  const button = { disabled: false, addEventListener(_type: string, fn: ClickHandler) { onClick = fn; } };
  const document = {
    hidden: initiallyHidden,
    getElementById: (name: string) => name === "continue-offer" ? button : null,
    addEventListener(type: string, fn: () => void) {
      if (type === "visibilitychange") onVisibility = fn;
    },
  };
  const sandbox = {
    document, Date: { now: () => now },
    window: { location: { replace: (url: string) => nav.push(url) } },
    setTimeout(fire: () => void, ms: number) { timers.set(++id, { at: now + ms, fire }); return id; },
    clearTimeout(handle: number) { timers.delete(handle); },
    fetch() {
      posts++;
      return new Promise<MockResponse>(resolve => pending.push(() =>
        resolve({ ok: true, json: async () => ({ destinationUrl: MERCHANT }) })));
    },
  };
  runInContext(script, createContext(sandbox));
  return {
    nav, posts: () => posts, flush: () => flushQueue(pending),
    hide(hidden: boolean) { document.hidden = hidden; onVisibility(); },
    click() { if (!button.disabled) onClick({ preventDefault() {} }); },
    tick(ms: number) {
      now += ms;
      for (const [handle, timer] of timers) {
        if (timer.at <= now) { timers.delete(handle); timer.fire(); }
      }
    },
  };
}

async function checkVisibility(): Promise<void> {
  for (const mode of ["direct", "token"] as const) {
    const tab = tabHarness(mode);
    tab.tick(700);
    tab.hide(true);
    tab.tick(3000);
    tab.hide(false);
    tab.tick(1099);
    check(mode + " pauses the remaining delay", !tab.posts() && !tab.nav.length, "before final millisecond");
    tab.tick(1);
    await tab.flush();
    check(mode + " resumes exactly once", tab.nav.join() === MERCHANT, "visible deadline");
    const late = tabHarness(mode, true, 0);
    late.tick(5000);
    late.hide(false);
    late.tick(5000);
    check(mode + " hidden at load and timeout prevent auto navigation", !late.posts() && !late.nav.length, "manual only");
    if (mode === "token") {
      late.click(); late.click();
      await late.flush();
      check("manual after timeout claims once", late.posts() === 1 && late.nav.join() === MERCHANT, "double click");
    }
  }
  const direct = tabHarness("direct");
  direct.click(); direct.tick(2000);
  check("manual anchor stops automatic redirect", direct.nav.length === 0, "native link only");
  const racing = tabHarness("token", false, 0);
  racing.hide(true);
  await racing.flush();
  check("claim finishing in background waits", racing.posts() === 1 && racing.nav.length === 0, "hidden");
  racing.tick(6000); racing.hide(false);
  check("queued claim waits for click after long absence", !racing.nav.length, "visible");
  racing.click(); racing.hide(true); racing.hide(false);
  check("queued claim reused without second POST", racing.posts() === 1 && racing.nav.join() === MERCHANT, "manual");
  const expired = tabHarness("token", true, 0, 30000);
  expired.tick(30001); expired.hide(false); expired.click();
  check("expired token routes to thank-you without POST", expired.posts() === 0 && expired.nav.join() === THANKYOU, "expired");
}

async function runScenarios(): Promise<void> {
  await checkVisibility();
  for (const name of SCENARIOS) {
    await runScenario(name);
  }
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  if (failures > 0) {
    process.exitCode = 1;
  }
}

runScenarios().catch((error: unknown) => {
  total += 1;
  failures += 1;
  console.log(
    `FAIL  vm harness threw  ${error instanceof Error ? error.message : String(error)}`,
  );
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = 1;
});
