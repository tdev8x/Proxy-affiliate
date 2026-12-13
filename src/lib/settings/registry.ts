import "server-only";

import { z } from "zod";

import type { SettingKey, SettingValue } from "./keys";

export type { SettingKey, SettingValue };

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

export const SETTING_REGISTRY = {
  safe_mode_enabled: { schema: z.boolean(), defaultValue: false },
  safe_mode_html: { schema: z.string().max(200_000), defaultValue: "" },
  safe_mode_until: { schema: z.int().min(0).max(2_000_000_000), defaultValue: 0 },
  thankyou_html: { schema: z.string().max(200_000), defaultValue: "" },
  interstitial_copy: { schema: z.string().max(4_000), defaultValue: "" },
  interstitial_delay_ms: {
    schema: z.int().min(0).max(10_000),
    defaultValue: 1800,
    envKey: "INTERSTITIAL_DELAY_MS",
  },
  hidden_tab_timeout_s: { schema: z.int().min(1).max(300), defaultValue: 30 },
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
  platform_split_enabled: { schema: z.boolean(), defaultValue: false },
} as const;

export function isSettingKey(value: string): value is SettingKey {
  return Object.prototype.hasOwnProperty.call(SETTING_REGISTRY, value);
}

export const SETTING_KEYS: readonly SettingKey[] = Object.keys(SETTING_REGISTRY).filter(isSettingKey);

export function settingDefault<K extends SettingKey>(key: K): SettingValue<K> {
  return SETTING_REGISTRY[key].defaultValue as SettingValue<K>;
}

function parseRaw<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> | null {
  const parsed = SETTING_REGISTRY[key].schema.safeParse(raw);
  return parsed.success ? (parsed.data as SettingValue<K>) : null;
}

export function parseStored<K extends SettingKey>(key: K, raw: unknown): SettingValue<K> | null {
  try {
    return parseRaw(key, raw);
  } catch {
    return null;
  }
}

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
