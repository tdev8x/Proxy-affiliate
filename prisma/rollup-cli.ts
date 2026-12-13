import { runRollup } from "../src/lib/analytics/rollup";
import { computeCutoff, dayKeyOf, dayKeyToUtcMs } from "../src/lib/analytics/retention";
import { getEnv } from "../src/lib/config/env";
import { disconnectPrisma } from "../src/lib/db/prisma";
import { disconnectRedis } from "../src/lib/db/redis";

/**
 * DailyStat rollup CLI (D44). Mirrors prisma/retention-cleanup.ts: dev-only guard, explicit
 * .env load, singleton clients, disconnect in finally. DRY-RUN is the default; only the
 * literal "--apply" flag writes. Reads CLICK_LOG_RETENTION_DAYS through getEnv() (never
 * process.env directly) so the window matches the retention job exactly.
 *
 * Default range is [today - retentionDays, today] in UTC. Override with
 * --from=YYYY-MM-DD --to=YYYY-MM-DD (both inclusive, validated).
 */

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function assertNotProduction(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      'Refusing to run: NODE_ENV is "production". The rollup is a maintenance job; schedule it through your deployment tooling instead.',
    );
  }
}

function argValue(name: string): string | undefined {
  const prefix = `--${name}=`;
  const found = process.argv.find((arg) => arg.startsWith(prefix));
  return found === undefined ? undefined : found.slice(prefix.length);
}

function validateDay(name: string, value: string): string {
  if (!DAY_PATTERN.test(value)) {
    throw new Error(`--${name} must be YYYY-MM-DD, got "${value}".`);
  }
  return value;
}

async function main(): Promise<void> {
  assertNotProduction();

  try {
    process.loadEnvFile();
  } catch {
    // No .env file (configuration supplied entirely via the environment); nothing to load.
  }

  const retentionDays = getEnv().CLICK_LOG_RETENTION_DAYS;
  const now = new Date();

  const fromArg = argValue("from");
  const toArg = argValue("to");

  const toDay = toArg !== undefined ? validateDay("to", toArg) : dayKeyOf(now);
  const fromDay =
    fromArg !== undefined
      ? validateDay("from", fromArg)
      : dayKeyOf(new Date(computeCutoff(now, retentionDays).cutoffMs));

  if (dayKeyToUtcMs(fromDay) > dayKeyToUtcMs(toDay)) {
    throw new Error(`--from (${fromDay}) must not be after --to (${toDay}).`);
  }

  const apply = process.argv.includes("--apply");

  console.log(`retentionDays=${retentionDays}`);
  console.log(`fromDay=${fromDay}`);
  console.log(`toDay=${toDay}`);

  const result = await runRollup({ fromDay, toDay, apply });

  for (const day of result.days) {
    console.log(
      `DAY ${day.day} links=${day.linkRows} reject=${day.rejectRow} orphanClicks=${day.orphanClicks}`,
    );
  }

  console.log(
    `ROLLUP_RUN apply=${apply} fromDay=${fromDay} toDay=${toDay} days=${result.days.length} rowsWritten=${result.rowsWritten}`,
  );
}

main()
  .catch((error: unknown) => {
    const message = error instanceof Error ? error.message : "Unknown error during rollup.";
    console.error(`Rollup failed: ${message}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await disconnectPrisma();
    await disconnectRedis();
  });
