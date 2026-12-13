type InterstitialBase = {
  readonly delayMs: number;
  readonly hiddenTimeoutSeconds?: number;
  readonly copy: string;
  readonly title: string;
};

export type DirectInterstitialInput = InterstitialBase & {
  readonly mode?: "direct";
  readonly destinationUrl: string;
};

export type TokenInterstitialInput = InterstitialBase & {
  readonly mode: "token";
  readonly token: string;
  readonly claimPath: string;
  readonly lifetimeMs?: number;
};

export type InterstitialInput = DirectInterstitialInput | TokenInterstitialInput;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function jsStringLiteral(value: string): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026");
}

function resolvePresentation(input: InterstitialBase): {
  readonly title: string;
  readonly copy: string;
  readonly delay: number;
} {
  const delay =
    Number.isFinite(input.delayMs) && input.delayMs > 0 ? Math.floor(input.delayMs) : 0;
  const title = input.title.trim().length > 0 ? input.title : "Redirecting…";
  const copy =
    input.copy.trim().length > 0 ? input.copy : "You are being redirected to the offer.";
  return { title, copy, delay };
}

function visibilityScript(delay: number, timeoutSeconds: number, lifetimeMs?: number): string {
  const timeout = Number.isFinite(timeoutSeconds) ? Math.min(300, Math.max(1, timeoutSeconds)) * 1000 : 30000;
  const lifetime = lifetimeMs !== undefined && Number.isFinite(lifetimeMs) ? Math.max(0, lifetimeMs) : null;
  return `
    var remaining = ${delay};
    var hiddenLimit = ${timeout};
    var hiddenAt = null, startedAt = 0, timer = null;
    var manual = false, started = false, finished = false, queued = null;
    var paused = document.getElementById("paused");
    ${lifetime === null ? "" : `var expires = Date.now() + ${lifetime};`}

    function cancelTimer() {
      if (timer !== null) { clearTimeout(timer); timer = null; }
    }
    function release(value) {
      if (finished) return;
      if (document.hidden || hiddenAt !== null || manual) {
        queued = value;
        ${lifetime === null ? "" : "if (button) button.disabled = false;"}
        return;
      }
      ${lifetime === null ? "" : "if (Date.now() >= expires) value = claimPath;"}
      finished = true;
      ${lifetime === null ? "" : "if (button) button.disabled = true;"}
      window.location.replace(value);
    }
    function proceed() {
      if (document.hidden || hiddenAt !== null || manual || finished) return;
      cancelTimer();
      ${lifetime === null ? "" : "if (Date.now() >= expires) { release(claimPath); return; }"}
      if (queued !== null) { release(queued); return; }
      if (!started) { started = true; ${lifetime === null ? "go();" : "try { go(); } catch (e) { conclude(); }"} }
    }
    function resume() {
      if (finished) return;
      if (document.hidden) {
        if (hiddenAt !== null) return;
        hiddenAt = Date.now();
        if (timer !== null) {
          remaining = Math.max(0, remaining - Math.max(0, hiddenAt - startedAt));
          cancelTimer();
        }
        return;
      }
      if (hiddenAt !== null) {
        if (Date.now() - hiddenAt >= hiddenLimit) {
          manual = true;
          if (paused) paused.hidden = false;
        }
        hiddenAt = null;
      }
      if (manual || timer !== null) return;
      if (!remaining || started) { proceed(); return; }
      startedAt = Date.now();
      timer = setTimeout(proceed, remaining);
    }
    ${lifetime === null ? `var anchor = document.getElementById("continue-offer");
    if (anchor) anchor.addEventListener("click", function () { finished = true; cancelTimer(); });` : ""}
    document.addEventListener("visibilitychange", resume);
    resume();`;
}

export function renderInterstitial(input: InterstitialInput): string {
  if (input.mode === "token") {
    return renderTokenInterstitial(input);
  }
  return renderDirectInterstitial(input);
}

function renderDirectInterstitial(input: DirectInterstitialInput): string {
  const { title, copy, delay } = resolvePresentation(input);

  const safeTitle = escapeHtml(title);
  const safeCopy = escapeHtml(copy);
  const safeHref = escapeHtml(input.destinationUrl);
  const targetLiteral = jsStringLiteral(input.destinationUrl);

  const redirectScript = input.hiddenTimeoutSeconds !== undefined
    ? visibilityScript(delay, input.hiddenTimeoutSeconds)
    : delay > 0
      ? `    var delay = ${delay};\n    setTimeout(go, delay);`
      : `    go();`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="origin">
<meta name="robots" content="noindex, nofollow">
<title>${safeTitle}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #0f172a; color: #e2e8f0; }
  main { max-width: 30rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 0.75rem; }
  p { margin: 0 0 1.25rem; line-height: 1.5; color: #cbd5e1; }
  a { color: #60a5fa; }
</style>
</head>
<body>
<main>
<h1>${safeTitle}</h1>
<p>${safeCopy}</p>
${input.hiddenTimeoutSeconds === undefined ? "" : '<p id="paused" role="status" hidden>Automatic redirect paused. Select Continue to proceed.</p>\n'}<p><a href="${safeHref}" rel="noopener"${input.hiddenTimeoutSeconds === undefined ? "" : ' id="continue-offer"'}>Continue to the offer</a></p>
</main>
<script>
(function () {
  try {
    var target = ${targetLiteral};
    function go() { ${input.hiddenTimeoutSeconds !== undefined ? "release(target);" : "window.location.replace(target);"} }
${redirectScript}
  } catch (e) {}
})();
</script>
</body>
</html>`;
}

function renderTokenInterstitial(input: TokenInterstitialInput): string {
  const { title, copy, delay } = resolvePresentation(input);

  const safeTitle = escapeHtml(title);
  const safeCopy = escapeHtml(copy);
  const tokenLiteral = jsStringLiteral(input.token);
  const claimPathLiteral = jsStringLiteral(input.claimPath);

  const timed = input.hiddenTimeoutSeconds !== undefined;
  const startScript = input.hiddenTimeoutSeconds === undefined
    ? `  try { ${delay > 0 ? `setTimeout(go, ${delay});` : "go();"} } catch (e) { conclude(); }`
    : visibilityScript(delay, input.hiddenTimeoutSeconds, input.lifetimeMs ?? Number.MAX_SAFE_INTEGER);

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="origin">
<meta name="robots" content="noindex, nofollow">
<title>${safeTitle}</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center;
    font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    background: #0f172a; color: #e2e8f0; }
  main { max-width: 30rem; padding: 2rem; text-align: center; }
  h1 { font-size: 1.25rem; font-weight: 600; margin: 0 0 0.75rem; }
  p { margin: 0 0 1.25rem; line-height: 1.5; color: #cbd5e1; }
  button { font: inherit; color: #0f172a; background: #60a5fa; border: 0;
    border-radius: 0.5rem; padding: 0.6rem 1.2rem; cursor: pointer; }
  button:disabled { opacity: 0.5; cursor: default; }
</style>
</head>
<body>
<main>
<h1>${safeTitle}</h1>
<p>${safeCopy}</p>
${timed ? '<p id="paused" role="status" hidden>Automatic redirect paused. Select Continue to proceed.</p>\n' : ""}<p><button type="button" id="continue-offer">Continue to the offer</button></p>
</main>
<script>
(function () {
  var token = ${tokenLiteral};
  var claimPath = ${claimPathLiteral};
  var replyKey = "destination" + "Url";
  var attempts = 0;
  var released = false;
  var inFlight = false;
  var button = document.getElementById("continue-offer");

  ${timed ? "" : "function release(value) { window.location.replace(value); }"}

  function conclude() {
    if (released) { return; }
    released = true;
    attempts = 2;
    if (button) { button.disabled = true; }
    release(claimPath);
  }

  function go() {
    if (released || inFlight || attempts >= 2) { return; }
    attempts += 1;
    inFlight = true;
    fetch(claimPath, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token: token })
    }).then(function (res) {
      return res.json().then(function (data) {
        var next = data && typeof data[replyKey] === "string" ? data[replyKey] : "";
        if (res.ok && next) {
          if (released) { return; }
          released = true;
          inFlight = false;
          release(next);
        } else {
          inFlight = false;
          conclude();
        }
      });
    }).catch(conclude);
  }

  if (button) {
    button.addEventListener("click", function (event) {
      event.preventDefault();
      ${timed ? "if (!document.hidden) { manual = false; if (paused) paused.hidden = true; proceed(); }" : "go();"}
    });
  }

${startScript}
})();
</script>
</body>
</html>`;
}
