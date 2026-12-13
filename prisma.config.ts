import { defineConfig } from "prisma/config";

// Prisma 6.19.3 reads prisma.config.ts and warns that `package.json#prisma` is deprecated and
// removed in Prisma 7. The seed command moves here verbatim.
//
// IMPORTANT: as soon as a config file is present, Prisma DISABLES its automatic .env loading
// (it logs "Prisma config detected, skipping environment variable loading"), which would leave
// the schema's env("DATABASE_URL") unresolved. Restore it explicitly: loadEnvFile() honours
// precedence (variables already present in the real environment win, like --env-file).
try {
  process.loadEnvFile();
} catch {
  // No .env file (configuration supplied entirely via the environment); nothing to load.
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    seed: "node --conditions=react-server --import tsx prisma/seed.ts",
  },
});
