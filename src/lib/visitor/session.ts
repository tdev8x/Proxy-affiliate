import "server-only";

import { getPrisma } from "@/lib/db/prisma";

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
