import "server-only";

import { PrismaClient } from "@prisma/client";

import { getEnv } from "@/lib/config/env";

const globalForPrisma = globalThis as unknown as { affToolPrisma?: PrismaClient };

let cached: PrismaClient | null = null;

function constructClient(): PrismaClient {
  const env = getEnv();
  const client = new PrismaClient();

  if (env.NODE_ENV !== "production") {
    globalForPrisma.affToolPrisma = client;
  }

  return client;
}

export function getPrisma(): PrismaClient {
  if (cached !== null) {
    return cached;
  }

  const existing = globalForPrisma.affToolPrisma;
  if (existing !== undefined) {
    cached = existing;
    return cached;
  }

  cached = constructClient();
  return cached;
}

export async function disconnectPrisma(): Promise<void> {
  if (cached === null && globalForPrisma.affToolPrisma === undefined) {
    return;
  }

  const instance = cached ?? globalForPrisma.affToolPrisma;

  cached = null;
  globalForPrisma.affToolPrisma = undefined;

  if (instance === undefined) {
    return;
  }

  try {
    await instance.$disconnect();
  } catch {
    // Disconnect is best effort; cleanup above must still happen.
  }
}
