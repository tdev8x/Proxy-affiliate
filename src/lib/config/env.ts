import "server-only";

import { z } from "zod";

/**
 * The ONLY module allowed to read process.env. Every other module must call getEnv(),
 * so a missing or malformed variable fails once, readably, at first use.
 *
 * Intentionally NOT validated here (Docker Compose / dev-seed concerns, not runtime app
 * config): POSTGRES_USER, POSTGRES_PASSWORD, POSTGRES_DB, POSTGRES_HOST_PORT,
 * REDIS_HOST_PORT, TZ, ADMIN_SEED_EMAIL, ADMIN_SEED_PASSWORD.
 */

const MIN_SECRET_LENGTH = 32;

function blankToUndefined(value: unknown): unknown {
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

function isHttpUrl(value: string): boolean {
  try {
    const { protocol } = new URL(value);
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

const optionalInteger = (min: number, max: number, fallback: number) =>
  z.preprocess(blankToUndefined, z.coerce.number().int().min(min).max(max).default(fallback));

const secret = z
  .string({ error: "must be set" })
  .min(MIN_SECRET_LENGTH, { error: `must be at least ${MIN_SECRET_LENGTH} characters` });

const envSchema = z.object({
  DATABASE_URL: z
    .string({ error: "must be set" })
    .refine((value) => value.startsWith("postgresql://") || value.startsWith("postgres://"), {
      error: "must be a non-empty postgresql:// or postgres:// URL",
    }),
  REDIS_URL: z
    .string({ error: "must be set" })
    .refine((value) => value.startsWith("redis://") || value.startsWith("rediss://"), {
      error: "must be a non-empty redis:// or rediss:// URL",
    }),
  // Reserved — no consumer yet: owner = canonical URL building (token links / admin base).
  APP_BASE_URL: z.string({ error: "must be set" }).refine(isHttpUrl, {
    error: "must be a valid absolute http(s) URL",
  }),
  // Reserved — documentation-only: Next.js reads PORT, never APP_PORT.
  APP_PORT: optionalInteger(1, 65535, 3000),
  NODE_ENV: z.preprocess(
    blankToUndefined,
    z.enum(["development", "test", "production"]).default("development"),
  ),
  // Reserved — no consumer yet: owner = one-time token claim (Silent Bridge v2). Required
  // secret: removing it would silently stop validating the deployed value.
  LINK_TOKEN_SECRET: secret,
  VISITOR_COOKIE_SECRET: secret,
  // Consumed by admin session auth: owner = admin session auth. The signing key for every
  // admin session cookie (src/lib/admin/session.ts signs and verifies with it). Same
  // required-secret warning: removing it would silently stop validating the deployed value
  // and break every existing admin session.
  ADMIN_SESSION_SECRET: secret,
  // Consumed by src/lib/analytics/retention.ts (D50 log-retention job).
  CLICK_LOG_RETENTION_DAYS: optionalInteger(1, 3650, 30),
  // Kill switch for the interstitial render path. "direct" embeds the destination (today's
  // byte-frozen behaviour); "token" embeds only a one-time token + claim path. Env-only on
  // purpose: it must stay trustworthy when the settings layer is degraded, so it is NOT a
  // SystemSetting and has no registry entry.
  INTERSTITIAL_RENDER_MODE: z.preprocess(
    blankToUndefined,
    z.enum(["direct", "token"]).default("direct"),
  ),
  // Licence-server best-effort visit stamp (GĐ-C3-AFF). Both OPTIONAL: when
  // LIC_INTERNAL_SECRET is unset, markFreeVisit() is a no-op and the affiliate redirect is
  // completely unaffected. LIC_INTERNAL_URL must be https://; http:// is accepted only for
  // localhost/127.0.0.1 (dev against a local licence server).
  LIC_INTERNAL_URL: z.preprocess(
    blankToUndefined,
    z
      .string({ error: "must be a valid absolute URL" })
      .url({ error: "must be a valid absolute URL" })
      .refine(
        (value) => {
          const { protocol, hostname } = new URL(value);
          if (protocol === "https:") {
            return true;
          }
          return protocol === "http:" && (hostname === "localhost" || hostname === "127.0.0.1");
        },
        { error: "must be https:// (http:// allowed only for localhost/127.0.0.1)" },
      )
      .optional(),
  ),
  // Optional shared secret for POST /internal/free/visit. Never placed in a URL, log line or
  // response body; it is sent only as an internal secret request header. >= 32 chars when set.
  LIC_INTERNAL_SECRET: z.preprocess(
    blankToUndefined,
    z
      .string({ error: "must be a string" })
      .min(MIN_SECRET_LENGTH, { error: `must be at least ${MIN_SECRET_LENGTH} characters` })
      .optional(),
  ),
  // These 5 are OPTIONAL env overrides of SystemSetting, used only as tier 3 fallback.
  // VISITOR_DEDUP_SIZE is consumed by the /r/[slug] serve path: it caps the per-visitor
  // recentLinkIds dedup ring (of which visitor_dedup_size is the primary source).
  INTERSTITIAL_DELAY_MS: optionalInteger(0, 10_000, 1800),
  LINK_TOKEN_TTL_S: optionalInteger(30, 600, 90),
  IP_RATE_LIMIT_MIN: optionalInteger(1, 1_000, 10),
  IP_RATE_LIMIT_DAY: optionalInteger(1, 100_000, 60),
  VISITOR_DEDUP_SIZE: optionalInteger(1, 50, 5),
  // Tier-3 fallback representation of the safe_mode_until setting (decision Q4). Runtime-
  // managed like safe_mode_enabled/safe_mode_html: it intentionally has NO registry envKey
  // linkage, and is expected to stay 0 in practice (no env override tier for this key).
  SAFE_MODE_UNTIL: optionalInteger(0, 2_000_000_000, 0),
});

export type AppEnv = z.infer<typeof envSchema>;

export class EnvValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EnvValidationError";
  }
}

let cachedEnv: AppEnv | null = null;

export function loadEnv(): AppEnv {
  if (cachedEnv !== null) {
    return cachedEnv;
  }

  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const reasons = new Map<string, string>();
    for (const issue of parsed.error.issues) {
      const [head] = issue.path;
      const name = head === undefined ? "environment" : String(head);
      if (!reasons.has(name)) {
        reasons.set(name, issue.message);
      }
    }
    const detail = Array.from(reasons, ([name, reason]) => `  - ${name}: ${reason}`).join("\n");
    throw new EnvValidationError(`Invalid environment configuration:\n${detail}`);
  }

  cachedEnv = Object.freeze(parsed.data);
  return cachedEnv;
}

export function getEnv(): AppEnv {
  return loadEnv();
}
