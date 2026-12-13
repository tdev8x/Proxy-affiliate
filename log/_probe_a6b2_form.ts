// A6b.2 gate — the settings FORM metadata and its wiring to the A6b.1 write path.
//
// Pure/semi-pure: no DB, no Redis, no React render. It imports the real modules (the registry
// and the client-safe form metadata) and reads the two client components' source as text. It
// runs under `--conditions=react-server` like every other gate, so importing registry.ts is safe.
//
// Prints TOTAL=<n> FAILURES=<n> as the LAST line; EXIT != 0 <=> FAILURES > 0.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  SETTING_FORM_KEY_ORDER,
  SETTING_FORM_META,
  SETTING_GROUPS,
} from "@/lib/settings/form-meta";
import { SETTING_KEYS, isSettingKey, parseStored } from "@/lib/settings/registry";

let total = 0;
let failures = 0;

function record(ok: boolean, label: string, measured: string): void {
  total += 1;
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}  [${measured}]`);
}

function errMsg(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readSource(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), "utf8");
}

// Removes block and line comments so a key name that appears only in prose does not count as a
// code reference. Strings containing "//" are not present in the files this gate inspects.
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}

function hasLabel(meta: { readonly label: string }): boolean {
  return typeof meta.label === "string" && meta.label.trim().length > 0;
}

try {
  const metaKeys = Object.keys(SETTING_FORM_META);
  const groupIds = new Set(SETTING_GROUPS.map((group) => group.id));

  // F1 — 15 meta entries.
  record(
    metaKeys.length === 15,
    "(F1) Object.keys(SETTING_FORM_META).length === 15",
    `length=${metaKeys.length}`,
  );

  // F2 — exact set equality with the registry, both directions.
  {
    const missing = SETTING_KEYS.filter((key) => !metaKeys.includes(key));
    const extra = metaKeys.filter((key) => !isSettingKey(key));
    record(
      missing.length === 0 && extra.length === 0 && metaKeys.length === SETTING_KEYS.length,
      "(F2) SETTING_FORM_META keys === SETTING_KEYS (both directions)",
      `missing=[${missing.join(",")}] extra=[${extra.join(",")}] meta=${metaKeys.length} registry=${SETTING_KEYS.length}`,
    );
  }

  // F3 — every entry has a non-empty Vietnamese label.
  {
    const bad = SETTING_KEYS.filter((key) => !hasLabel(SETTING_FORM_META[key]));
    record(
      bad.length === 0,
      "(F3) every meta entry has a non-empty label",
      `ok=${SETTING_KEYS.length - bad.length}/${SETTING_KEYS.length} bad=[${bad.join(",")}]`,
    );
  }

  // F4 — every group is one of SETTING_GROUPS ids.
  {
    const bad = SETTING_KEYS.filter((key) => !groupIds.has(SETTING_FORM_META[key].group));
    record(
      bad.length === 0,
      "(F4) every meta group is a SETTING_GROUPS id",
      `groups=[${[...groupIds].join(",")}] bad=[${bad.join(",")}]`,
    );
  }

  // F5 — exactly two handledBy safe-mode-card, precisely the two safe-mode keys.
  {
    const handled = SETTING_KEYS.filter(
      (key) => SETTING_FORM_META[key].handledBy === "safe-mode-card",
    );
    const ok =
      handled.length === 2 &&
      handled.includes("safe_mode_enabled") &&
      handled.includes("safe_mode_until");
    record(
      ok,
      '(F5) handledBy "safe-mode-card" is exactly safe_mode_enabled + safe_mode_until',
      `handled=[${handled.join(",")}]`,
    );
  }

  // F6 — boolean kind parses both booleans through the registry.
  {
    const boolKeys = SETTING_KEYS.filter((key) => SETTING_FORM_META[key].kind === "boolean");
    const bad = boolKeys.filter(
      (key) => parseStored(key, true) !== true || parseStored(key, false) !== false,
    );
    record(
      bad.length === 0 && boolKeys.length > 0,
      "(F6) boolean keys parse true and false via parseStored",
      `boolKeys=${boolKeys.length} bad=[${bad.join(",")}]`,
    );
  }

  // F7 — select kind has >= 2 options.
  {
    const selectKeys = SETTING_KEYS.filter((key) => SETTING_FORM_META[key].kind === "select");
    const bad = selectKeys.filter(
      (key) => (SETTING_FORM_META[key].options?.length ?? 0) < 2,
    );
    record(
      bad.length === 0 && selectKeys.length > 0,
      "(F7) select keys have >= 2 options",
      `selectKeys=${selectKeys.length} bad=[${bad.join(",")}]`,
    );
  }

  // F8 — numeric min/max equal the registry bounds (min ok, min-1 rejected; max ok, max+1 rejected).
  {
    const numericKeys = SETTING_KEYS.filter((key) => SETTING_FORM_META[key].kind === "number");
    const problems: string[] = [];
    for (const key of numericKeys) {
      const meta = SETTING_FORM_META[key];
      if (meta.min === undefined || meta.max === undefined) {
        problems.push(`${key}:missing-bound`);
        continue;
      }
      if (parseStored(key, meta.min) === null) problems.push(`${key}:min(${meta.min})`);
      if (parseStored(key, meta.min - 1) !== null) problems.push(`${key}:min-1(${meta.min - 1})`);
      if (parseStored(key, meta.max) === null) problems.push(`${key}:max(${meta.max})`);
      if (parseStored(key, meta.max + 1) !== null) problems.push(`${key}:max+1(${meta.max + 1})`);
    }
    record(
      problems.length === 0 && numericKeys.length > 0,
      "(F8) numeric meta min/max equal registry bounds (min ok / min-1 null, max ok / max+1 null)",
      `numericKeys=${numericKeys.length} problems=[${problems.join(",")}]`,
    );
  }

  // F9 — every select option value parses; a sentinel does not.
  {
    const selectKeys = SETTING_KEYS.filter((key) => SETTING_FORM_META[key].kind === "select");
    const problems: string[] = [];
    for (const key of selectKeys) {
      for (const option of SETTING_FORM_META[key].options ?? []) {
        if (parseStored(key, option.value) === null) problems.push(`${key}:${option.value}`);
      }
      if (parseStored(key, "__NOT_AN_OPTION__") !== null) problems.push(`${key}:sentinel`);
    }
    record(
      problems.length === 0 && selectKeys.length > 0,
      '(F9) every select option passes parseStored; "__NOT_AN_OPTION__" fails',
      `problems=[${problems.join(",")}]`,
    );
  }

  // F10 — htmlVerbatim exactly safe_mode_html + thankyou_html.
  {
    const verbatim = SETTING_KEYS.filter((key) => SETTING_FORM_META[key].htmlVerbatim === true);
    const ok =
      verbatim.length === 2 &&
      verbatim.includes("safe_mode_html") &&
      verbatim.includes("thankyou_html");
    record(
      ok,
      "(F10) htmlVerbatim is exactly safe_mode_html + thankyou_html",
      `verbatim=[${verbatim.join(",")}]`,
    );
  }

  // F11 — save order mirrors the registry declaration order.
  {
    const ok =
      SETTING_FORM_KEY_ORDER.length === SETTING_KEYS.length &&
      SETTING_FORM_KEY_ORDER.every((key, index) => key === SETTING_KEYS[index]);
    record(
      ok,
      "(F11) SETTING_FORM_KEY_ORDER matches SETTING_KEYS order",
      `form=${SETTING_FORM_KEY_ORDER.length} registry=${SETTING_KEYS.length}`,
    );
  }

  // F12 — static wiring: SettingsForm uses settingUpdateAction only; SafeModeCard uses
  // safeModeToggleAction only. SettingsForm must not reference safe_mode_enabled in code.
  {
    const form = stripComments(readSource("src/app/(admin)/admin/settings/SettingsForm.tsx"));
    const card = stripComments(readSource("src/app/(admin)/admin/settings/SafeModeCard.tsx"));
    const formOk =
      form.includes("settingUpdateAction(") &&
      !form.includes("safeModeToggleAction") &&
      !form.includes("safe_mode_enabled");
    const cardOk =
      card.includes("safeModeToggleAction(") && !card.includes("settingUpdateAction(");
    record(
      formOk && cardOk,
      "(F12) static wiring: form->settingUpdateAction, card->safeModeToggleAction, no cross-edit",
      `formOk=${formOk} cardOk=${cardOk} formUsesToggle=${form.includes("safeModeToggleAction")} formKeyRef=${form.includes("safe_mode_enabled")} cardUsesUpdate=${card.includes("settingUpdateAction")}`,
    );
  }

  // F13 — static client safety of form-meta: no server-only, no registry value import, no zod runtime.
  {
    const source = stripComments(readSource("src/lib/settings/form-meta.ts"));
    const hasServerOnly = source.includes("server-only");
    const hasRegistryValueImport =
      /import\s+(?!type\b)[^;\n]*from\s+["'](?:\.\/registry|@\/lib\/settings\/registry)["']/.test(
        source,
      );
    const hasZodRuntime = /import\s+(?!type\b)[^;\n]*from\s+["']zod["']/.test(source);
    record(
      !hasServerOnly && !hasRegistryValueImport && !hasZodRuntime,
      "(F13) form-meta is client-safe: no server-only, no registry value import, no zod runtime",
      `serverOnly=${hasServerOnly} registryValueImport=${hasRegistryValueImport} zodRuntime=${hasZodRuntime}`,
    );
  }

  // F14 — static copy: SettingsForm contains no raw-HTML injection.
  {
    const source = readSource("src/app/(admin)/admin/settings/SettingsForm.tsx");
    const present = source.includes("dangerouslySetInnerHTML");
    record(!present, "(F14) SettingsForm contains no dangerouslySetInnerHTML", `present=${present}`);
  }

  // F15 — SELF-DETECT positive control: the label predicate accepts a real label and rejects "".
  {
    const sampleKey = SETTING_FORM_KEY_ORDER[0] ?? "safe_mode_enabled";
    const realOk = hasLabel(SETTING_FORM_META[sampleKey]);
    const fabricated = { ...SETTING_FORM_META[sampleKey], label: "" };
    const fabricatedFails = !hasLabel(fabricated);
    record(
      realOk && fabricatedFails,
      "(F15) SELF-DETECT: real label passes, fabricated empty label fails",
      `key=${sampleKey} realOk=${realOk} fabricatedFails=${fabricatedFails}`,
    );
  }
} catch (error: unknown) {
  record(false, "gate threw", errMsg(error));
}

console.log(`TOTAL=${total} FAILURES=${failures}`);
if (failures > 0) {
  process.exitCode = 1;
}
