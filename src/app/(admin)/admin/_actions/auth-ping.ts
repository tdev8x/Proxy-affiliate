"use server";

import { assertAdmin } from "@/lib/admin/require-admin";

export async function pingAction(): Promise<{ ok: true; uid: string }> {
  const session = await assertAdmin("admin.write");
  return { ok: true, uid: session.uid };
}
