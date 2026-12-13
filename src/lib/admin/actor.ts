import "server-only";

import { getPrisma } from "@/lib/db/prisma";
import type { AdminSession } from "@/lib/admin/session";
import type { CampaignActor } from "@/lib/admin/campaigns";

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
