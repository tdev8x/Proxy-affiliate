import { defineConfig } from "prisma/config";

try {
  process.loadEnvFile();
} catch {
}

export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: {
    seed: "node --conditions=react-server --import tsx prisma/seed.ts",
  },
});
