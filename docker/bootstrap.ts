import { PrismaClient, ProviderType } from "@prisma/client";
import { prepareSetup } from "../src/lib/admin/setup-token";
import { SETTING_KEYS, settingDefault } from "../src/lib/settings/registry";

const db = new PrismaClient();

// Production creates no sample campaigns, links or traffic. Never reset an existing owner.
async function bootstrap() {
  await db.$transaction(async (tx) => {
    await prepareSetup(tx);
    for (const key of SETTING_KEYS) {
      await tx.systemSetting.upsert({
        where: { key }, create: { key, valueJson: settingDefault(key) }, update: {},
      });
    }
    for (const provider of Object.values(ProviderType)) {
      const enabled = provider === ProviderType.SHOPEE;
      await tx.platformProfile.upsert({
        where: { provider },
        create: { provider, isEnabled: enabled, trafficWeight: enabled ? 100 : 0 },
        update: {},
      });
    }
  }, { timeout: 30000 });
  console.log("Production bootstrap complete");
}

bootstrap().catch(() => {
  console.error("Bootstrap failed. Check the database and write access to runtime/web.");
  process.exitCode = 1;
}).finally(() => db.$disconnect());
