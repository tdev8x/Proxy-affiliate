import "server-only";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import type { Prisma } from "@prisma/client";

const directory = "runtime/web";
const file = directory + "/setup-token";
const format = /^[a-f0-9]{64}$/;

// Bootstrap and the first account creation must make the empty-table decision serially.
export async function lockSetup(tx: Prisma.TransactionClient): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(63421309)`;
}

async function readToken(): Promise<string | null> {
  try {
    const value = (await readFile(file, "utf8")).trim();
    return format.test(value) ? value : null;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function tokenMatches(input: string): Promise<boolean> {
  if (!format.test(input)) return false;
  const expected = await readToken();
  return !!expected && timingSafeEqual(Buffer.from(input), Buffer.from(expected));
}

export async function hasSetupToken(): Promise<boolean> {
  return (await readToken()) !== null;
}

export async function removeSetupToken(): Promise<void> {
  try {
    await unlink(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function prepareSetup(tx: Prisma.TransactionClient): Promise<void> {
  await lockSetup(tx);
  if (await tx.adminUser.count()) {
    await removeSetupToken();
    return;
  }
  if (await hasSetupToken()) return;
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const tmp = file + "." + randomBytes(12).toString("hex");
  await writeFile(tmp, randomBytes(32).toString("hex") + "\n", { flag: "wx", mode: 0o600 });
  await rename(tmp, file);
}
