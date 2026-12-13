// Runs every contract gate sequentially and reports a single table plus raw check sums.
//
// Gate order matters: `_probe_d59_gate` asserts a pristine Redis keyspace, so it runs LAST,
// after every other gate has cleaned up. The type contract (`tsc` on tsconfig.probe.json) runs
// first as gate number 0 but is excluded from the check sums because it has no check count.

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

// `_probe_d59_gate` MUST stay last (pristine-keyspace assertion).
const GATES = [
  "_regression_92",
  "_probe_claim_d2",
  "_probe_d3_render",
  "_probe_c3",
  "_probe_d50_gate",
  "_probe_d44_gate",
  "_probe_d55",
  "_probe_d56",
  "_probe_a6_gate",
  "_probe_d5857_gate",
  "_probe_a4_campaigns",
  "_probe_a5_links",
  "_probe_d35",
  "_probe_a6b_settings",
  "_probe_a6b2_form",
  "_probe_a6c_platforms",
  "_probe_a7_dashboard",
  "_probe_a7b_charts",
  "_probe_a8a_audit",
  "_probe_lic_freevisit",
  "_probe_a8b_visitors",
  "_probe_a8c_security",
  "_probe_a8d_changelog",
  "_probe_d64_toolbar",
  "_probe_rotator_dedup",
  "_probe_platform_split",
  "_probe_d59_gate",
];

const TOTAL_RE = /TOTAL=(\d+)\s+FAILURES=(\d+)/g;

/** Returns the last `TOTAL=<n> FAILURES=<n>` seen in `output`, or null. */
function lastTotals(output) {
  let match = null;
  let current;
  TOTAL_RE.lastIndex = 0;
  while ((current = TOTAL_RE.exec(output)) !== null) {
    match = current;
  }
  return match === null
    ? null
    : { total: Number(match[1]), failures: Number(match[2]) };
}

function tailLines(text, count) {
  const lines = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines.slice(-count).join("\n");
}

let anyFailed = false;
let sumTotal = 0;
let sumFailures = 0;

// ---------------------------------------------------------------- gate 0: typecheck
{
  const result = spawnSync(
    process.execPath,
    [join(repoRoot, "node_modules", "typescript", "bin", "tsc"), "--noEmit", "-p", "tsconfig.probe.json"],
    { cwd: repoRoot, encoding: "utf8" },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  if (result.status !== 0) {
    anyFailed = true;
    console.log(`FAIL typecheck:probes exit=${result.status ?? "null"}`);
    console.log(tailLines(output, 20));
  } else {
    console.log("PASS typecheck:probes");
  }
}

// ---------------------------------------------------------------- gates 1..N
for (const gate of GATES) {
  const result = spawnSync(
    process.execPath,
    ["--conditions=react-server", "--import", "tsx", `log/${gate}.ts`],
    { cwd: repoRoot, encoding: "utf8" },
  );
  const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
  const totals = lastTotals(output);
  const exitCode = result.status;

  if (exitCode !== 0 || totals === null) {
    anyFailed = true;
    console.log(`FAIL ${gate} exit=${exitCode === null ? "null" : exitCode}`);
    console.log(tailLines(output, 20));
    if (totals !== null) {
      sumTotal += totals.total;
      sumFailures += totals.failures;
    }
    continue;
  }

  if (totals.failures > 0) {
    anyFailed = true;
    console.log(`FAIL ${gate} TOTAL=${totals.total} FAILURES=${totals.failures}`);
    console.log(tailLines(output, 20));
  } else {
    console.log(`PASS ${gate} TOTAL=${totals.total} FAILURES=${totals.failures}`);
  }
  sumTotal += totals.total;
  sumFailures += totals.failures;
}

console.log("");
console.log(`SUM_TOTAL=${sumTotal} SUM_FAILURES=${sumFailures}`);

process.exitCode = anyFailed ? 1 : 0;
