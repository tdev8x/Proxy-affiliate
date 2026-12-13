import "server-only";

import { evaluateRequestGate } from "@/lib/anti-spam/gate";
import { peekRateLimit } from "@/lib/anti-spam/rate-limit";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";
import { getSetting, getSettingsDiagnostics } from "@/lib/settings/read";

/**
 * Diagnostic health endpoint.
 *
 * It reveals only the CALLER'S OWN rate-limit key part (the derived "v4:..."/"v6:.../
 * "unknown" fragment), never the raw client IP, no headers echoing a cookie, and no
 * connection string or secret. Because it exposes per-caller bucket state it must not be
 * exposed publicly without an explicit operator decision.
 *
 * The handler NEVER spends a visitor's quota: a health check must only PEEK at bucket
 * state, never increment it. It also never throws and never returns 500 — a missing
 * companion is reported as 503 with degraded windows, not as an error.
 */
export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Plain reachability probe: one PING per call.
 *
 * Returns false only when that ping itself fails or throws. It deliberately does NOT wait
 * for the socket to reach "ready", registers no listeners and has no timeout constant —
 * the old warm-up hid the settings tier's cold-start rejection and made this diagnostic
 * lie. A cold start now surfaces honestly as a non-zero coldStartSkips (informational, NOT
 * a health signal) while reachability.redis reports the plain truth of this ping.
 */
async function pingRedis(): Promise<boolean> {
  try {
    const reply = await getRedis().ping();
    return reply === "PONG";
  } catch {
    return false;
  }
}

async function pingPostgres(): Promise<boolean> {
  try {
    await getPrisma().$queryRaw`SELECT 1`;
    return true;
  } catch {
    return false;
  }
}

function windowReport(decision: {
  count: number;
  limit: number;
  allowed: boolean;
  degraded: boolean;
}): { count: number; limit: number; allowed: boolean; degraded: boolean } {
  return {
    count: decision.count,
    limit: decision.limit,
    allowed: decision.allowed,
    degraded: decision.degraded,
  };
}

export async function GET(request: Request): Promise<Response> {
  try {
    // Reads run FIRST. This is the very first Redis traffic in a fresh process, so it is
    // where a cold-start rejection legitimately lands — as coldStartSkips (informational),
    // never as redisFailures. The reachability ping then observes a warmed socket instead
    // of the pre-ready rejection, so an informational cold start is not mistaken for an
    // outage. A genuinely unreachable Redis still fails this ping and is reported as
    // unreachable (503).
    const gate = await evaluateRequestGate(request.headers);

    const [limitMin, limitDay] = await Promise.all([
      getSetting("ip_rate_limit_min"),
      getSetting("ip_rate_limit_day"),
    ]);

    const [minWindow, dayWindow] = await Promise.all([
      peekRateLimit("min", gate.ipKeyPart, limitMin),
      peekRateLimit("day", gate.ipKeyPart, limitDay),
    ]);

    const [redisReachable, postgresReachable] = await Promise.all([
      pingRedis(),
      pingPostgres(),
    ]);

    const diagnostics = getSettingsDiagnostics();
    const healthy = redisReachable && postgresReachable;

    const body = {
      status: healthy ? "ok" : "degraded",
      reject: gate.reject,
      ipKeyPart: gate.ipKeyPart,
      country: gate.country,
      windows: {
        min: windowReport(minWindow),
        day: windowReport(dayWindow),
      },
      settingsDiagnostics: {
        redisFailures: diagnostics.redisFailures,
        postgresFailures: diagnostics.postgresFailures,
        coldStartSkips: diagnostics.coldStartSkips,
      },
      reachability: {
        redis: redisReachable,
        postgres: postgresReachable,
      },
    };

    return Response.json(body, {
      status: healthy ? 200 : 503,
      headers: { "cache-control": "no-store" },
    });
  } catch {
    // Defensive only: every dependency above already swallows its own errors, so this is
    // unreachable in practice. It exists so the route can never surface a 500.
    return Response.json(
      { status: "degraded", error: "health check failed" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
