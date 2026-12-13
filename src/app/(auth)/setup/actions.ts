"use server";

import { redirect } from "next/navigation";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { lockSetup, removeSetupToken, tokenMatches } from "@/lib/admin/setup-token";
import { getPrisma } from "@/lib/db/prisma";

export async function createOwner(form: FormData) {
  const email = z.email().max(254).safeParse(String(form.get("email") ?? "").trim().toLowerCase());
  const password = String(form.get("password") ?? "");
  const token = String(form.get("token") ?? "").trim();
  if (!email.success || password.length < 16 || Buffer.byteLength(password) > 72 ||
      password !== form.get("confirm")) redirect("/setup?error=fields");

  const db = getPrisma();
  if (!(await tokenMatches(token))) redirect("/setup?error=token");
  const passwordHash = await bcrypt.hash(password, 12);
  const created = await db.$transaction(async tx => {
    await lockSetup(tx);
    if ((await tx.adminUser.count()) !== 0 || !(await tokenMatches(token))) return false;
    await tx.adminUser.create({ data: { email: email.data, passwordHash, role: "OWNER" } });
    return true;
  });
  // Commit first. A filesystem failure cannot reopen registration once any account exists.
  if (created) {
    await removeSetupToken().catch(() => console.error("Setup complete. Token cleanup will retry at bootstrap."));
  }
  redirect("/login");
}
