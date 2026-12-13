"use server";

import { resolveActor } from "@/lib/admin/actor";
import { assertAdmin } from "@/lib/admin/require-admin";
import {
  flushIpCounters,
  unblockByToken,
  type SecurityWindow,
} from "@/lib/admin/security";

/**
 * Server Actions for the /admin/security write contract (A8c). Each action calls
 * assertAdmin("admin.write") as its FIRST statement, unwrapped — ".write" already implies
 * OWNER. Nothing else lives here: no env reads, no client imports, no Prisma. This file is an
 * auth + delegation wrapper over lib/admin/security.ts.
 *
 * assertAdmin throws "UNAUTHORIZED" on failure and that throw is deliberately NOT caught.
 * Only errors from the service layer below the gate are caught, and the caught branch returns
 * a constant Vietnamese string (never the raw error, which could leak a connection string or
 * stack).
 */

const ERR_INVALID_TOKEN = "Mã gỡ chặn không hợp lệ.";
const ERR_NOT_FOUND = "Không tìm thấy bộ đếm tương ứng.";
const ERR_UNBLOCK = "Redis không khả dụng — không gỡ được chặn.";
const ERR_FLUSH = "Redis không khả dụng — không xóa được bộ đếm.";

export async function securityUnblockAction(
  token: string,
): Promise<
  | { ok: true; masked: string; window: SecurityWindow }
  | { ok: false; error: string }
> {
  const actor = await resolveActor(await assertAdmin("admin.write"));
  try {
    const result = await unblockByToken(actor, token);
    if (!result.ok) {
      if (result.reason === "INVALID_TOKEN") {
        return { ok: false, error: ERR_INVALID_TOKEN };
      }
      if (result.reason === "NOT_FOUND") {
        return { ok: false, error: ERR_NOT_FOUND };
      }
      return { ok: false, error: ERR_UNBLOCK };
    }
    return { ok: true, masked: result.masked, window: result.window };
  } catch {
    return { ok: false, error: ERR_UNBLOCK };
  }
}

export async function securityFlushAction(): Promise<
  | { ok: true; deleted: number; truncated: boolean }
  | { ok: false; error: string }
> {
  const actor = await resolveActor(await assertAdmin("admin.write"));
  try {
    const result = await flushIpCounters(actor);
    if (!result.ok) {
      return { ok: false, error: ERR_FLUSH };
    }
    return { ok: true, deleted: result.deleted, truncated: result.truncated };
  } catch {
    return { ok: false, error: ERR_FLUSH };
  }
}
