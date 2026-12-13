import "server-only";

import { getPrisma } from "@/lib/db/prisma";
import type { AdminSession } from "@/lib/admin/session";
import type { CampaignActor } from "@/lib/admin/campaigns";

/**
 * Resolve an immutable email snapshot for each audit write. Do not add email to
 * AdminSession: that type is also the signed cookie payload; adding a field would put
 * email in the cookie and invalidate every existing cookie, logging out every admin.
 *
 * Each operator-initiated write incurs one extra query. These writes are rare; resolving
 * inside verifySessionCookie instead would add the query to every admin page render.
 * Select email only so passwordHash never enters this audit path. A missing row or query
 * failure keeps the reliable uid and uses a visibly non-address sentinel; writeAuditLog
 * must not turn a broken audit input into a rejected edit.
 */
export const UNRESOLVED_ACTOR_EMAIL = "(unresolved)";

export async function resolveActor(session: AdminSession): Promise<CampaignActor> {
  try {
    const row = await getPrisma().adminUser.findUnique({
      where: { id: session.uid },
      select: { email: true },
    });
    return {
      actorId: session.uid,
      actorEmail: row?.email ?? UNRESOLVED_ACTOR_EMAIL,
    };
  } catch {
    return { actorId: session.uid, actorEmail: UNRESOLVED_ACTOR_EMAIL };
  }
}
