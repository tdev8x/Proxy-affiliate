import "server-only";

import { z } from "zod";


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
  APP_BASE_URL: z.string({ error: "must be set" }).refine(isHttpUrl, {
    error: "must be a valid absolute http(s) URL",
  }),
  APP_PORT: optionalInteger(1, 65535, 3000),
  TAILSCALE_HTTP_HOSTS: z.string().default("").transform(value =>
    value.split(",").map(host => host.trim().toLowerCase()).filter(Boolean)
  ).pipe(z.array(z.string().refine(host => {
    try {
      const url = new URL("http://" + host);
      if (url.host !== host || !url.port || url.port === "0") return false;
      return /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d+\.\d+$/.test(url.hostname)
        || /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(url.hostname);
    } catch {
      return false;
    }
  }, { error: "expected a Tailscale IP or MagicDNS name with port" }))),
  NODE_ENV: z.preprocess(
    blankToUndefined,
    z.enum(["development", "test", "production"]).default("development"),
  ),
  LINK_TOKEN_SECRET: secret,
  VISITOR_COOKIE_SECRET: secret,
  ADMIN_SESSION_SECRET: secret,
  CLICK_LOG_RETENTION_DAYS: optionalInteger(1, 3650, 30),
  INTERSTITIAL_RENDER_MODE: z.preprocess(
    blankToUndefined,
    z.enum(["direct", "token"]).default("direct"),
  ),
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
  LIC_INTERNAL_SECRET: z.preprocess(
    blankToUndefined,
    z
      .string({ error: "must be a string" })
      .min(MIN_SECRET_LENGTH, { error: `must be at least ${MIN_SECRET_LENGTH} characters` })
      .optional(),
  ),
  INTERSTITIAL_DELAY_MS: optionalInteger(0, 10_000, 1800),
  LINK_TOKEN_TTL_S: optionalInteger(30, 600, 90),
  IP_RATE_LIMIT_MIN: optionalInteger(1, 1_000, 10),
  IP_RATE_LIMIT_DAY: optionalInteger(1, 100_000, 60),
  VISITOR_DEDUP_SIZE: optionalInteger(1, 50, 5),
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
