import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/db/prisma";

export async function writeAuditLog(entry: {
  readonly actorId: string | null;
  readonly actorEmail: string;
  readonly action: string;
  readonly entityType: string;
  readonly entityId: string | null;
  readonly before: unknown;
  readonly after: unknown;
}): Promise<void> {
  try {
    await getPrisma().adminAuditLog.create({
      data: {
        actorId: entry.actorId,
        actorEmail: entry.actorEmail,
        action: entry.action,
        entityType: entry.entityType,
        entityId: entry.entityId,
        beforeJson: serialise(entry.before),
        afterJson: serialise(entry.after),
        ipAddress: null,
        userAgent: null,
      },
    });
  } catch {
  }
}

function serialise(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === null || value === undefined) {
    return Prisma.DbNull;
  }
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
