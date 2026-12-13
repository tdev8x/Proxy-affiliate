import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

import {
  BCRYPT_SALT_ROUNDS,
  MIN_SEED_PASSWORD_LENGTH,
} from "./seed-config";

class SeedConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeedConfigError";
  }
}

function assertNotProduction(): void {
  if (process.env.NODE_ENV === "production") {
    throw new SeedConfigError(
      'Refusing to run: NODE_ENV is "production". Password reset is dev-only; rotate the owner password through your deployment secret store instead.',
    );
  }
}

function readAdminEmail(): string {
  const email = process.env.ADMIN_SEED_EMAIL?.trim() ?? "";
  if (email.length === 0) {
    throw new SeedConfigError(
      "Refusing to run: ADMIN_SEED_EMAIL is missing or empty.",
    );
  }
  return email;
}

function readAdminPassword(): string {
  const password = process.env.ADMIN_SEED_PASSWORD ?? "";
  if (password.length === 0) {
    throw new SeedConfigError(
      "Refusing to run: ADMIN_SEED_PASSWORD is missing or empty.",
    );
  }
  if (password.length < MIN_SEED_PASSWORD_LENGTH) {
    throw new SeedConfigError(
      `Refusing to run: ADMIN_SEED_PASSWORD must be at least ${MIN_SEED_PASSWORD_LENGTH} characters long.`,
    );
  }
  return password;
}

async function main(): Promise<void> {
  assertNotProduction();
  const adminEmail = readAdminEmail();
  const adminPassword = readAdminPassword();

  const prisma = new PrismaClient();

  try {
    const admin = await prisma.adminUser.findUnique({
      where: { email: adminEmail },
      select: { id: true },
    });

    if (admin === null) {
      throw new SeedConfigError(
        `No AdminUser exists for ${adminEmail}. The account does not exist; \`npm run db:seed\` (with ADMIN_SEED_PASSWORD set) creates it.`,
      );
    }

    const passwordHash = await bcrypt.hash(adminPassword, BCRYPT_SALT_ROUNDS);

    // Only passwordHash is written: isActive, role and email stay operator-owned.
    await prisma.adminUser.update({
      where: { email: adminEmail },
      data: { passwordHash },
    });

    console.log(
      `Password reset for ${adminEmail}: passwordHash length ${passwordHash.length}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error
      ? error.message
      : "Unknown error while resetting the password.";
  console.error(`Password reset failed: ${message}`);
  process.exitCode = 1;
});
