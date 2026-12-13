"use server";

import { assertAdmin } from "@/lib/admin/require-admin";

/**
 * The single place that proves the action gate works before A4 adds real mutations.
 * It exists so the probe can assert this module calls assertAdmin("admin.write"):
 * every admin Server Action should route through requireAdmin/assertAdmin rather than
 * re-implementing the gate.
 */
export async function pingAction(): Promise<{ ok: true; uid: string }> {
  const session = await assertAdmin("admin.write");
  return { ok: true, uid: session.uid };
}
