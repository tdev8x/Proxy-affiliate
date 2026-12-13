import "server-only";

import { Prisma } from "@prisma/client";

import { getPrisma } from "@/lib/db/prisma";

/**
 * Writes a single AdminAuditLog row. before/after are JSON-serialised; a null argument
 * persists SQL NULL (Prisma.DbNull) rather than the string "null", so a re-read of the row
 * yields JS `null`. Prisma.JsonNull would store JSON null instead (a readable value, but not
 * SQL NULL), so it is deliberately not used here.
 *
 * ipAddress and userAgent are left null. Deferral comment: Server Actions do not carry a
 * trusted client IP today, and inventing one from a spoofable header (e.g. X-Forwarded-For)
 * would make the audit trail worse than no audit trail. Header plumbing is intentionally
 * not added here.
 *
 * This function never throws: the create is wrapped in try/catch and swallowed. Rationale:
 * an audit write failing must not become a failed campaign edit — the operator's intent is
 * the authoritative record, and a lost audit row is recoverable while a rejected edit is not.
 */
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
    // Swallowed by design: never let a failed audit write surface as a failed mutation.
  }
}

function serialise(value: unknown): Prisma.InputJsonValue | typeof Prisma.DbNull {
  if (value === null || value === undefined) {
    return Prisma.DbNull;
  }
  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}
