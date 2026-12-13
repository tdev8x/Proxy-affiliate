import "server-only";

import { z } from "zod";

import type { SettingKey, SettingValue } from "./keys";

// The client-safe type surface lives in ./keys so a Client Component can import the types
// without pulling "server-only" into the browser bundle. Re-exported here so no existing
// importer of these names breaks.
export type { SettingKey, SettingValue };

// Mirrors env.ts's isHttpUrl WITHOUT importing env (which is server-only and does environment
// work). Accepts "" — the documented "no fallback configured" value — and otherwise requires an
// absolute http(s) URL via the URL constructor.
function isHttpUrlOrEmpty(value: string): boolean {
  if (value === "") {
    return true;
  }
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

// Adding a key here is a deliberate contract change, not a hot-plug.
export const SETTING_REGISTRY = {
  safe_mode_enabled: { schema: z.boolean(), defaultValue: false },
  safe_mode_html: { schema: z.string().max(200_000), defaultValue: "" },
  // Auto-expiry deadline for safe mode, decided at request time (no scheduler, no write-back).
  // default 0 = manual toggle only (current behaviour preserved); a positive value is an
  // auto-expiry deadline in Unix epoch SECONDS: once now passes it, the effective safe mode
  // turns off by read-side evaluation even though safe_mode_enabled stays true.
  safe_mode_until: { schema: z.int().min(0).max(2_000_000_000), defaultValue: 0 },
  // Reserved — no consumer yet: rendered by the future thank-you page step.
  thankyou_html: { schema: z.string().max(200_000), defaultValue: "" },
  interstitial_copy: { schema: z.string().max(4_000), defaultValue: "" },
  interstitial_delay_ms: {
    schema: z.int().min(0).max(10_000),
    defaultValue: 1800,
    envKey: "INTERSTITIAL_DELAY_MS",
  },
  // Maximum continuous time hidden before automatic navigation is cancelled.
  hidden_tab_timeout_s: { schema: z.int().min(1).max(300), defaultValue: 30 },
  // One-time token TTL for the claim step.
  link_token_ttl_s: {
    schema: z.int().min(30).max(600),
    defaultValue: 90,
    envKey: "LINK_TOKEN_TTL_S",
  },
  ip_rate_limit_min: {
    schema: z.int().min(1).max(1_000),
    defaultValue: 10,
    envKey: "IP_RATE_LIMIT_MIN",
  },
  ip_rate_limit_day: {
    schema: z.int().min(1).max(100_000),
    defaultValue: 60,
    envKey: "IP_RATE_LIMIT_DAY",
  },
  visitor_dedup_size: {
    schema: z.int().min(1).max(50),
    defaultValue: 5,
    envKey: "VISITOR_DEDUP_SIZE",
  },
  // Country match policy applied before platform selection.
  geo_routing_mode: {
    schema: z.enum(["OFF", "PREFER_LOCAL", "STRICT_LOCAL"]),
    defaultValue: "OFF",
  },
  custom_ua_blocklist: { schema: z.string().max(20_000), defaultValue: "" },
  global_fallback_url: {
    schema: z
      .string()
      .max(2_000)
      .refine(isHttpUrlOrEmpty, { error: "must be empty or an absolute http(s) URL" }),
    defaultValue: "",
  },
  // Opt in to a provider draw before link selection in /r/[slug].
  platform_split_enabled: { schema: z.boolean(), defaultValue: false },
} as const;

export function isSettingKey(value: string): value is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_REGISTRY, value);
}

export const SETTING_KEYS: readonly SettingKey[] = Object.keys(SETTING_REGISTRY).filter(isSettingKey);

export function settingDefault<K extends SettingKey>(key: K): SettingValue<K> {
  // Each registry entry's defaultValue already satisfies its own schema; this cast only
  // reifies the key->schema->value pairing that TS cannot express through the generic index.
  return SETTING_REGISTRY[key].defaultValue as SettingValue<K>;
}

function parseRaw<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> | null {
  const parsed = SETTING_REGISTRY[key].schema.safeParse(raw);
  return parsed.success ? (parsed.data as SettingValue<K>) : null;
}

// For values that arrive ALREADY DECODED (Prisma row.valueJson, getEnv() output).
// Never JSON.parse: a text value that happens to look like JSON must stay verbatim.
export function parseStored<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> | null {
  try {
    return parseRaw(key, raw);
  } catch {
    return null;
  }
}

// For values that arrive as a serialized string (Redis GET). A non-JSON string is
// validated as-is, so plain text survives the decode attempt untouched.
export function parseCached<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> | null {
  try {
    if (typeof raw === "string") {
      try {
        return parseRaw(key, JSON.parse(raw) as unknown);
      } catch {
        return parseRaw(key, raw);
      }
    }
    return parseRaw(key, raw);
  } catch {
    return null;
  }
}
