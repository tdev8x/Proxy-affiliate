import "server-only";

import { Redis } from "ioredis";

import { getEnv } from "@/lib/config/env";

const globalForRedis = globalThis as unknown as { affToolRedis?: Redis };

let cached: Redis | null = null;

function constructClient(): Redis {
  const env = getEnv();
  const client = new Redis(env.REDIS_URL, {
    lazyConnect: false,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 1500,
    commandTimeout: 1000,
    retryStrategy: () => 2000,
  });

  // A cache outage must stay silent on the request path and must never throw.
  // Nothing here may include the connection URL or credentials.
  client.on("error", () => {
    // Swallowed by design: the resolver falls back to Postgres/defaults.
  });

  if (env.NODE_ENV !== "production") {
    globalForRedis.affToolRedis = client;
  }

  return client;
}

export function getRedis(): Redis {
  if (cached !== null) {
    return cached;
  }

  const existing = globalForRedis.affToolRedis;
  if (existing !== undefined) {
    cached = existing;
    return cached;
  }

  cached = constructClient();
  return cached;
}

export async function disconnectRedis(): Promise<void> {
  if (cached === null && globalForRedis.affToolRedis === undefined) {
    return;
  }

  const instance = cached ?? globalForRedis.affToolRedis;

  cached = null;
  globalForRedis.affToolRedis = undefined;

  if (instance === undefined) {
    return;
  }

  try {
    instance.disconnect();
  } catch {
    // Already closed or unreachable; nothing further to release.
  }
}
