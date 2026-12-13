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

// Enabled only for SHOPEE so the rotator has a single live platform; the other three
// stay registered-but-disabled to exercise the multi-platform admin UI.
const SEED_PLATFORMS: readonly SeedPlatform[] = [
  { provider: "SHOPEE", isEnabled: true, trafficWeight: 100 },
  { provider: "LAZADA", isEnabled: false, trafficWeight: 0 },
  { provider: "TIKTOK_SHOP", isEnabled: false, trafficWeight: 0 },
  { provider: "OTHER", isEnabled: false, trafficWeight: 0 },
];

// The three original demo links are DEAL traffic (weights 50/30/20, sum 100).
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

// HUB traffic demonstrates the 70% bucket (weights 10/10/10/15/15/20/20, sum 100).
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
  // ADMIN_SEED_EMAIL is the lookup key, so it is required unconditionally.
  const adminEmail = readAdminEmail();

  const prisma = new PrismaClient();

  try {
    const existingAdmin = await prisma.adminUser.findUnique({
      where: { email: adminEmail },
      select: { id: true },
    });

    // ADMIN_SEED_PASSWORD is only read, validated and hashed when the owner row is
    // missing: an existing row already carries the operator's hash, and rotating that
    // hash is `npm run db:reset-password`, never the seed.
    if (existingAdmin === null) {
      const adminPassword = readAdminPassword();
      const passwordHash = await bcrypt.hash(adminPassword, BCRYPT_SALT_ROUNDS);

      // Bootstrap-only owner account: create seeds email/passwordHash/OWNER/isActive, while
      // the update branch is deliberately empty because passwordHash is operator-owned. A
      // rotated password must survive a re-seed, so the seed only creates the owner account
      // when it does not exist.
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

    // Contract for every upsert in this file: the `update` branch may only contain fields
    // that describe the catalogue/definition (labels, link weights, role, tags, provider,
    // template copy, timezone) and must NEVER contain fields an operator controls at
    // runtime. The forbidden set, named explicitly: isActive, isEnabled, archivedAt (except
    // the documented null), startAt, endAt, fallbackUrl, trafficWeight, passwordHash, and
    // any SystemSetting valueJson. The seed owns identity and copy, not lifecycle.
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
      // isActive, startAt, endAt and fallbackUrl are operator-owned lifecycle fields
      // (maintenance switch, scheduling window, last-resort destination), so they are
      // deliberately absent here: a re-seed must never erase an operator's live state.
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
        // isEnabled is the operator's on/off switch in production (and trafficWeight plus
        // the template columns are their tuning knobs), so the update branch stays empty:
        // the seed only guarantees the profile row EXISTS, never flips the switch.
        update: {},
      });
    }

    for (const key of SETTING_KEYS) {
      // SETTING_KEYS is derived from SETTING_REGISTRY; this guard documents the contract
      // and keeps the two from silently drifting apart.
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
        // Insert-only: a re-seed must never overwrite an operator-tuned value.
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
        // The seed owns the catalogue definition, not the operator's enable/archive
        // decisions, so isActive is deliberately absent here: a re-seed must never
        // re-enable a link an operator disabled. archivedAt is still nulled so a re-seed
        // restores an archived row's bookkeeping, as documented in prisma/README.md.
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
