import "server-only";

import { evaluateRequestGate } from "@/lib/anti-spam/gate";
import { peekRateLimit } from "@/lib/anti-spam/rate-limit";
import { getPrisma } from "@/lib/db/prisma";
import { getRedis } from "@/lib/db/redis";
import { getSetting, getSettingsDiagnostics } from "@/lib/settings/read";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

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
    return Response.json(
      { status: "degraded", error: "health check failed" },
      { status: 503, headers: { "cache-control": "no-store" } },
    );
  }
}
