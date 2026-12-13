import {
  computeCutoff,
  dayKeyOf,
  planRetention,
  runRetention,
} from "../src/lib/analytics/retention";
import { getEnv } from "../src/lib/config/env";
import { disconnectPrisma, getPrisma } from "../src/lib/db/prisma";
import { disconnectRedis } from "../src/lib/db/redis";

/**
 * ClickLog retention CLI (D50). Mirrors prisma/reset-password.ts: dev-only guard, explicit
 * .env load, singleton clients, disconnect in finally. DRY-RUN is the default; only the
 * literal "--apply" flag deletes. Reads CLICK_LOG_RETENTION_DAYS through getEnv() (never
 * process.env directly) so the value is validated exactly like the app reads it.
 */

function assertNotProduction(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      'Refusing to run: NODE_ENV is "production". Retention cleanup is dev-only; schedule it through your deployment tooling instead.',
    );
  }
}

async function main(): Promise<void> {
  assertNotProduction();

  try {
    process.loadEnvFile();
  } catch {
    // No .env file (configuration supplied entirely via the environment); nothing to load.
  }

  const retentionDays = getEnv().CLICK_LOG_RETENTION_DAYS;
  const apply = process.argv.includes("--apply");
  const now = new Date();

  const { cutoffDay } = computeCutoff(now, retentionDays);

  const rolledUpRows = await getPrisma().dailyStat.findMany({
    distinct: ["day"],
    select: { day: true },
  });
  const rolledUpDays = rolledUpRows.map((row) => dayKeyOf(row.day));

  const plan = planRetention({ now, retentionDays, rolledUpDays });

  console.log(`CLICK_LOG_RETENTION_DAYS=${retentionDays}`);
  console.log(`cutoffDay=${cutoffDay}`);
  console.log(`rolledUpDays=${rolledUpDays.length} [${rolledUpDays.join(",")}]`);
  console.log(`candidateDays=${plan.candidateDays.length} [${plan.candidateDays.join(",")}]`);
  console.log(`skippedOldDays=${plan.skippedOldDays.length} [${plan.skippedOldDays.join(",")}]`);

  const result = await runRetention({ now, retentionDays, apply });

  console.log(
    `RETENTION_RUN apply=${apply} deletedDays=${result.deletedDays.length} deletedClicks=${result.deletedClicks} deletedRejectKeys=${result.deletedRejectKeys}`,
  );
}

main()
  .catch((error: unknown) => {
    const message =
      error instanceof Error ? error.message : "Unknown error during retention cleanup.";
    console.error(`Retention cleanup failed: ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
    await disconnectRedis();
  });
