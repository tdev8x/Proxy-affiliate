import "server-only";

import sanitizeHtml from "sanitize-html";

import { writeAuditLog } from "@/lib/admin/audit";
import { getPrisma } from "@/lib/db/prisma";

/**
 * /admin/changelog — CRUD for the PublicChangelog announcement table (A8d). PublicChangelog
 * rows are operator-authored HTML announcements (safe-mode notices, maintenance windows). The
 * PUBLIC rendering of these rows lives in a separate repo (design §7.5) and is permanently out
 * of scope here; this repo only owns the admin CRUD and the write-path sanitization.
 *
 * Three load-bearing rules, NOT to be "improved" here:
 *
 * 1. SANITIZE ON EVERY WRITE. bodyHtml is always run through sanitizeChangelogHtml() and
 *    `sanitizedAt` is stamped on every create and every body update (design §5.3). The stored
 *    bodyHtml is therefore always the sanitized form; snapshot() persists that stored value in
 *    the audit row, never the raw input.
 *
 * 2. TITLE IS DATA, NOT HTML. The title column is stored verbatim and is only ever rendered
 *    through React escaping (the admin preview escapes text; the public renderer is another
 *    repo). It is never sanitized as HTML — sanitizing it would corrupt a legitimately literal
 *    title. The length cap is counted in CODE POINTS (Postgres CHARACTER semantics on
 *    VarChar(160)), not UTF-16 units.
 *
 * 3. POSTGRES ONLY. This domain never reads settings, never touches Redis. Keeping the Redis
 *    keyspace cold is required so `_probe_d59_gate` stays green (it asserts DBSIZE=1).
 */

export const CHANGELOG_TITLE_MAX = 160; // code points, matches column VarChar(160)
export const CHANGELOG_BODY_MAX = 20_000; // UTF-16 units of RAW input, product cap
export const CHANGELOG_LIST_MAX = 100; // page cap, honest truncated flag
export const CHANGELOG_ENTITY_TYPE = "changelog";

/** Fixed tag whitelist (design Q13). Nothing else survives sanitization. */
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

/** One row as it crosses the RSC boundary: dates are serialized to ISO strings here. */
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

/**
 * Sanitizes an operator-supplied body against the fixed whitelist. Pure and deterministic:
 * the same input always yields the same output (no timestamps, no randomness). Disallowed
 * tags are DISCARDED (script/style/iframe content dropped entirely; wrappers like div are
 * unwrapped and their text kept), attributes outside `a[href]` are stripped, and non
 * http(s) href schemes are removed.
 */
export function sanitizeChangelogHtml(raw: string): string {
  return sanitizeHtml(raw, SANITIZE_OPTIONS);
}

/**
 * Parses and validates raw action input into a ChangelogInput. Pure and independently
 * testable: it does NOT write anything and returns the RAW body (sanitization happens in the
 * CRUD functions). A body that sanitizes to "" (e.g. input that is only `<script>…</script>`)
 * is INVALID_INPUT. The title is trimmed; the body is NOT trimmed (whitespace in HTML is
 * meaningful).
 */
export function parseChangelogInput(title: unknown, bodyHtml: unknown): ChangelogParseResult {
  if (typeof title !== "string" || typeof bodyHtml !== "string") {
    return { ok: false, reason: "INVALID_INPUT" };
  }

  const trimmedTitle = title.trim();
  if (trimmedTitle.length === 0) {
    return { ok: false, reason: "INVALID_INPUT" };
  }
  // Code-point count matches Postgres CHARACTER semantics on VarChar(160).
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

/** Guards an id before it touches Prisma. Anything else maps to the NOT_FOUND path. */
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
    // A changelog cuid is 25 chars <= VarChar(32), so the full id is stored — no slicing.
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
    // updatedAt is @updatedAt — Prisma manages it; only sanitizedAt is set explicitly.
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
  // D65 lesson: a truthy string ("true") or number (1) must NOT pass — strictly boolean.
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
    // sanitizedAt is intentionally untouched: only a body change re-stamps it.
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

/**
 * Lists up to CHANGELOG_LIST_MAX newest entries with an honest truncated flag. Never throws:
 * a Prisma failure degrades to an empty list with degraded=true so the page shows a warning
 * instead of a 500. Dates are serialized to ISO strings here (the rows cross to a client).
 */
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
