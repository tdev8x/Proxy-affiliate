import "server-only";

import sanitizeHtml from "sanitize-html";

import { writeAuditLog } from "@/lib/admin/audit";
import { getPrisma } from "@/lib/db/prisma";


export const CHANGELOG_TITLE_MAX = 160;
export const CHANGELOG_BODY_MAX = 20_000;
export const CHANGELOG_LIST_MAX = 100;
export const CHANGELOG_ENTITY_TYPE = "changelog";

const SANITIZE_OPTIONS: Readonly<sanitizeHtml.IOptions> = Object.freeze({
  allowedTags: [
    "p",
    "br",
    "strong",
    "em",
    "ul",
    "ol",
    "li",
    "a",
    "h2",
    "h3",
    "blockquote",
    "code",
  ],
  allowedAttributes: { a: ["href"] },
  allowedSchemes: ["http", "https"],
  allowedSchemesAppliedToAttributes: ["href"],
  disallowedTagsMode: "discard",
});

export type ChangelogActor = {
  readonly actorId: string | null;
  readonly actorEmail: string;
};

export type ChangelogInput = {
  readonly title: string;
  readonly bodyHtml: string;
};

export type ChangelogParseResult =
  | { readonly ok: true; readonly value: ChangelogInput }
  | { readonly ok: false; readonly reason: "INVALID_INPUT" };

export type ChangelogWriteResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "INVALID_INPUT" | "NOT_FOUND" | "SAVE_FAILED" };

export type ChangelogRow = {
  readonly id: string;
  readonly title: string;
  readonly bodyHtml: string;
  readonly sanitizedAtIso: string | null;
  readonly isPublished: boolean;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
};

export type ChangelogListResult = {
  readonly rows: readonly ChangelogRow[];
  readonly truncated: boolean;
  readonly degraded: boolean;
};

type SnapshotSource = {
  readonly title: string;
  readonly isPublished: boolean;
  readonly bodyHtml: string;
};

type ChangelogSnapshot = {
  readonly title: string;
  readonly isPublished: boolean;
  readonly bodyHtml: string;
};

export function sanitizeChangelogHtml(raw: string): string {
  return sanitizeHtml(raw, SANITIZE_OPTIONS);
}

export function parseChangelogInput(title: unknown, bodyHtml: unknown): ChangelogParseResult {
  if (typeof title !== "string" || typeof bodyHtml !== "string") {
    return { ok: false, reason: "INVALID_INPUT" };
  }

  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  if ([...trimmedTitle].length > CHANGELOG_TITLE_MAX) {
    return { ok: false, reason: "INVALID_INPUT" };
  }

  if (bodyHtml.length > CHANGELOG_BODY_MAX) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  if (sanitizeChangelogHtml(bodyHtml).length === 0) {
    return { ok: false, reason: "INVALID_INPUT" };
  }

  return { ok: true, value: { title: trimmedTitle, bodyHtml } };
}

const CHANGELOG_ID_PATTERN = /^[a-z0-9]{1,32}$/;

export function isValidChangelogId(id: unknown): id is string {
  return typeof id === "string" && CHANGELOG_ID_PATTERN.test(id);
}

function snapshot(row: SnapshotSource): ChangelogSnapshot {
  return {
    title: row.title,
    isPublished: row.isPublished,
    bodyHtml: row.bodyHtml,
  };
}

async function audit(
  actor: ChangelogActor,
  action: string,
  entityId: string,
  before: ChangelogSnapshot | null,
  after: ChangelogSnapshot | null,
): Promise<void> {
  await writeAuditLog({
    actorId: actor.actorId,
    actorEmail: actor.actorEmail,
    action,
    entityType: CHANGELOG_ENTITY_TYPE,
    entityId,
    before,
    after,
  });
}

export async function createChangelogEntry(
  actor: ChangelogActor,
  title: unknown,
  bodyHtml: unknown,
): Promise<ChangelogWriteResult> {
  const parsed = parseChangelogInput(title, bodyHtml);
  if (!parsed.ok) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  const sanitized = sanitizeChangelogHtml(parsed.value.bodyHtml);
  try {
    const row = await getPrisma().publicChangelog.create({
      data: {
        title: parsed.value.title,
        bodyHtml: sanitized,
        sanitizedAt: new Date(),
        isPublished: false,
      },
    });
    await audit(actor, "changelog.create", row.id, null, snapshot(row));
    return { ok: true };
  } catch {
    return { ok: false, reason: "SAVE_FAILED" };
  }
}

export async function updateChangelogEntry(
  actor: ChangelogActor,
  id: unknown,
  title: unknown,
  bodyHtml: unknown,
): Promise<ChangelogWriteResult> {
  if (!isValidChangelogId(id)) {
    return { ok: false, reason: "NOT_FOUND" };
  }
  const parsed = parseChangelogInput(title, bodyHtml);
  if (!parsed.ok) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  try {
    const prisma = getPrisma();
    const existing = await prisma.publicChangelog.findUnique({ where: { id } });
    if (existing === null) {
      return { ok: false, reason: "NOT_FOUND" };
    }
    const sanitized = sanitizeChangelogHtml(parsed.value.bodyHtml);
    const updated = await prisma.publicChangelog.update({
      where: { id },
      data: { title: parsed.value.title, bodyHtml: sanitized, sanitizedAt: new Date() },
    });
    await audit(actor, "changelog.update", id, snapshot(existing), snapshot(updated));
    return { ok: true };
  } catch {
    return { ok: false, reason: "SAVE_FAILED" };
  }
}

export async function setChangelogPublished(
  actor: ChangelogActor,
  id: unknown,
  published: unknown,
): Promise<ChangelogWriteResult> {
  if (typeof published !== "boolean") {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  if (!isValidChangelogId(id)) {
    return { ok: false, reason: "NOT_FOUND" };
  }
  try {
    const prisma = getPrisma();
    const existing = await prisma.publicChangelog.findUnique({ where: { id } });
    if (existing === null) {
      return { ok: false, reason: "NOT_FOUND" };
    }
    const updated = await prisma.publicChangelog.update({
      where: { id },
      data: { isPublished: published },
    });
    await audit(actor, "changelog.publish", id, snapshot(existing), snapshot(updated));
    return { ok: true };
  } catch {
    return { ok: false, reason: "SAVE_FAILED" };
  }
}

export async function deleteChangelogEntry(
  actor: ChangelogActor,
  id: unknown,
): Promise<ChangelogWriteResult> {
  if (!isValidChangelogId(id)) {
    return { ok: false, reason: "NOT_FOUND" };
  }
  try {
    const prisma = getPrisma();
    const existing = await prisma.publicChangelog.findUnique({ where: { id } });
    if (existing === null) {
      return { ok: false, reason: "NOT_FOUND" };
    }
    await prisma.publicChangelog.delete({ where: { id } });
    await audit(actor, "changelog.delete", id, snapshot(existing), null);
    return { ok: true };
  } catch {
    return { ok: false, reason: "SAVE_FAILED" };
  }
}

export async function listChangelog(): Promise<ChangelogListResult> {
  try {
    const rows = await getPrisma().publicChangelog.findMany({
      take: CHANGELOG_LIST_MAX + 1,
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        title: true,
        bodyHtml: true,
        sanitizedAt: true,
        isPublished: true,
        createdAt: true,
        updatedAt: true,
      },
    });

    const truncated = rows.length > CHANGELOG_LIST_MAX;
    const sliced = rows.slice(0, CHANGELOG_LIST_MAX).map((row) => ({
      id: row.id,
      title: row.title,
      bodyHtml: row.bodyHtml,
      sanitizedAtIso: row.sanitizedAt === null ? null : row.sanitizedAt.toISOString(),
      isPublished: row.isPublished,
      createdAtIso: row.createdAt.toISOString(),
      updatedAtIso: row.updatedAt.toISOString(),
    }));

    return { rows: sliced, truncated, degraded: false };
  } catch {
    return { rows: [], truncated: false, degraded: true };
  }
}
