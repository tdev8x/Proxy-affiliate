import "server-only";

import { getPrisma } from "@/lib/db/prisma";

/**
 * Best-effort VisitorSession bookkeeping for one gated request.
 *
 * D36 (accepted trade-off): running one upsert per gated request is write amplification —
 * every click touches the row even when nothing but lastSeenAt changes. Batching these
 * touches (e.g. coalescing per visitor over a short window) is a later optimisation, not a
 * correctness requirement, so it is deliberately deferred here.
 *
 * Contract: never throws. Any failure (Postgres down, constraint violation, timeout)
 * resolves to null so the caller's redirect path is byte-identical whether the write
 * succeeded or not. Only lastSeenAt is updated; firstSeenAt and clickCount are preserved
 * here because click accounting now happens in recordVisitorClick (#11-B) AFTER selection,
 * not on this pre-selection touch.
 *
 * Returns the upserted row's id and recentLinkIds so the serve path can (a) wire
 * ClickLog.visitorSessionId without a second lookup and (b) feed the dedup ring; both are
 * null/[]-equivalent when the row could not be resolved.
 */
export async function touchVisitorSession(
  visitorKey: string,
  now: Date,
): Promise<{ id: string; recentLinkIds: string[] } | null> {
  try {
    const row = await getPrisma().visitorSession.upsert({
      where: { visitorKey },
      create: { visitorKey, firstSeenAt: now, lastSeenAt: now },
      update: { lastSeenAt: now },
    });
    return { id: row.id, recentLinkIds: row.recentLinkIds };
  } catch {
    return null;
  }
}
