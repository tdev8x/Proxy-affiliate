import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

import { hashDestinationUrl } from "../src/lib/rotator/url-hash";
import {
  SETTING_REGISTRY,
  SETTING_KEYS,
  settingDefault,
} from "../src/lib/settings/registry";
import {
  BCRYPT_SALT_ROUNDS,
  MIN_SEED_PASSWORD_LENGTH,
} from "./seed-config";

const DEMO_CAMPAIGN_SLUG = "demo";
const DEMO_CAMPAIGN_NAME = "Demo Campaign";
const DEMO_CAMPAIGN_TIMEZONE = "Asia/Ho_Chi_Minh";

type SeedLinkRole = "HUB" | "DEAL";

type SeedLink = {
  label: string;
  provider: "SHOPEE";
  weight: number;
  destinationUrl: string;
  role: SeedLinkRole;
  tags: string[];
};

type SeedPlatform = {
  provider: "SHOPEE" | "LAZADA" | "TIKTOK_SHOP" | "OTHER";
  isEnabled: boolean;
  trafficWeight: number;
};

const SEED_PLATFORMS: readonly SeedPlatform[] = [
  { provider: "SHOPEE", isEnabled: true, trafficWeight: 100 },
  { provider: "LAZADA", isEnabled: false, trafficWeight: 0 },
  { provider: "TIKTOK_SHOP", isEnabled: false, trafficWeight: 0 },
  { provider: "OTHER", isEnabled: false, trafficWeight: 0 },
];

const SEED_DEAL_LINKS: readonly SeedLink[] = [
  {
    label: "Shopee Flash Sale",
    provider: "SHOPEE",
    weight: 50,
    role: "DEAL",
    tags: [],
    destinationUrl:
      "https://shopee.vn/product/100001/200001?af_siteid=afftool&utm_source=rotator",
  },
  {
    label: "Shopee Best Seller",
    provider: "SHOPEE",
    weight: 30,
    role: "DEAL",
    tags: [],
    destinationUrl:
      "https://shopee.vn/product/100002/200002?af_siteid=afftool&utm_source=rotator",
  },
  {
    label: "Shopee New Arrival",
    provider: "SHOPEE",
    weight: 20,
    role: "DEAL",
    tags: [],
    destinationUrl:
      "https://shopee.vn/product/100003/200003?af_siteid=afftool&utm_source=rotator",
  },
];

const SEED_HUB_LINKS: readonly SeedLink[] = [
  {
    label: "Shopee Hub - Phones",
    provider: "SHOPEE",
    weight: 10,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300001/400001?af_siteid=afftool&utm_source=hub",
  },
  {
    label: "Shopee Hub - Fashion",
    provider: "SHOPEE",
    weight: 10,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300002/400002?af_siteid=afftool&utm_source=hub",
  },
  {
    label: "Shopee Hub - Home",
    provider: "SHOPEE",
    weight: 10,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300003/400003?af_siteid=afftool&utm_source=hub",
  },
  {
    label: "Shopee Hub - Beauty",
    provider: "SHOPEE",
    weight: 15,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300004/400004?af_siteid=afftool&utm_source=hub",
  },
  {
    label: "Shopee Hub - Toys",
    provider: "SHOPEE",
    weight: 15,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300005/400005?af_siteid=afftool&utm_source=hub",
  },
  {
    label: "Shopee Hub - Sports",
    provider: "SHOPEE",
    weight: 20,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300006/400006?af_siteid=afftool&utm_source=hub",
  },
  {
    label: "Shopee Hub - Grocery",
    provider: "SHOPEE",
    weight: 20,
    role: "HUB",
    tags: ["hub", "category"],
    destinationUrl:
      "https://shopee.vn/product/300007/400007?af_siteid=afftool&utm_source=hub",
  },
];

const SEED_LINKS: readonly SeedLink[] = [...SEED_DEAL_LINKS, ...SEED_HUB_LINKS];

class SeedConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SeedConfigError";
  }
}

function assertNotProduction(): void {
  if (process.env.NODE_ENV === "production") {
    throw new SeedConfigError(
      'Refusing to run: NODE_ENV is "production". The seed is dev-only.',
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

  const prisma = new PrismaClient();

  try {
    const existingAdmin = await prisma.adminUser.findUnique({
      where: { email: adminEmail },
      select: { id: true },
    });

    if (existingAdmin === null) {
      const adminPassword = readAdminPassword();
      const passwordHash = await bcrypt.hash(adminPassword, BCRYPT_SALT_ROUNDS);

      await prisma.adminUser.upsert({
        where: { email: adminEmail },
        create: {
          email: adminEmail,
          passwordHash,
          role: "OWNER",
          isActive: true,
        },
        update: {},
      });
    }

    const campaign = await prisma.campaign.upsert({
      where: { slug: DEMO_CAMPAIGN_SLUG },
      create: {
        slug: DEMO_CAMPAIGN_SLUG,
        name: DEMO_CAMPAIGN_NAME,
        isActive: true,
        startAt: null,
        endAt: null,
        timezone: DEMO_CAMPAIGN_TIMEZONE,
        fallbackUrl: null,
      },
      update: {
        name: DEMO_CAMPAIGN_NAME,
        timezone: DEMO_CAMPAIGN_TIMEZONE,
      },
    });

    for (const platform of SEED_PLATFORMS) {
      await prisma.platformProfile.upsert({
        where: { provider: platform.provider },
        create: {
          provider: platform.provider,
          isEnabled: platform.isEnabled,
          trafficWeight: platform.trafficWeight,
          utmTemplate: null,
          brandColor: null,
          interstitialCopy: null,
        },
        update: {},
      });
    }

    for (const key of SETTING_KEYS) {
      if (!Object.prototype.hasOwnProperty.call(SETTING_REGISTRY, key)) {
        continue;
      }

      await prisma.systemSetting.upsert({
        where: { key },
        create: {
          key,
          valueJson: settingDefault(key),
          updatedById: null,
        },
        update: {},
      });
    }

    for (const link of SEED_LINKS) {
      const urlHash = hashDestinationUrl(link.destinationUrl);

      await prisma.affiliateLink.upsert({
        where: {
          campaignId_urlHash: {
            campaignId: campaign.id,
            urlHash,
          },
        },
        create: {
          campaignId: campaign.id,
          label: link.label,
          destinationUrl: link.destinationUrl,
          urlHash,
          provider: link.provider,
          weight: link.weight,
          isActive: true,
          archivedAt: null,
          role: link.role,
          tags: link.tags,
        },
        update: {
          label: link.label,
          destinationUrl: link.destinationUrl,
          provider: link.provider,
          weight: link.weight,
          archivedAt: null,
          role: link.role,
          tags: link.tags,
        },
      });
    }

    const [
      adminCount,
      campaignCount,
      linkCount,
      hubCount,
      dealCount,
      platformCount,
      settingCount,
    ] = await Promise.all([
      prisma.adminUser.count(),
      prisma.campaign.count(),
      prisma.affiliateLink.count(),
      prisma.affiliateLink.count({ where: { role: "HUB" } }),
      prisma.affiliateLink.count({ where: { role: "DEAL" } }),
      prisma.platformProfile.count(),
      prisma.systemSetting.count(),
    ]);

    console.log(
      `Seed complete: admins=${adminCount} campaigns=${campaignCount} links=${linkCount} hub=${hubCount} deal=${dealCount} platforms=${platformCount} settings=${settingCount}`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message =
    error instanceof Error ? error.message : "Unknown error while seeding.";
  console.error(`Seed failed: ${message}`);
  process.exitCode = 1;
});
