// Deterministic draws plus real admin writes -> GET -> ClickLog on the dev database.
import { randomUUID } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { setPlatformEnabled, setPlatformWeight } from "@/lib/admin/platforms";
import { updateSetting } from "@/lib/admin/settings";
import { COOKIE_VISITOR_ID, REDIS_KEY_PREFIX_SETTING } from "@/lib/config/constants";
import { disconnectPrisma, getPrisma } from "@/lib/db/prisma";
import { disconnectRedis, getRedis } from "@/lib/db/redis";
import { selectLink, selectPlatformPool } from "@/lib/rotator/select-link";
import { deriveVisitorKey, mintVisitorValue } from "@/lib/visitor/identity";
import {
  browserHeaders, cleanupProbeCampaign, ensureProbeCampaign, randomIp,
  restoreRedisKeys, snapshotRedisKeys,
} from "./_probe_support";

process.loadEnvFile();
process.env.INTERSTITIAL_RENDER_MODE = "direct";
let total = 0;
let failures = 0;
function check(label: string, ok: boolean): void {
  total++;
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}`);
}

function checkDistribution(): void {
  const common = { isActive: true, archivedAt: null, role: "DEAL" as const, tags: [], destinationUrl: "https://example.org" };
  const links = [
    { ...common, id: "A", provider: "SHOPEE" as const, weight: 1 },
    { ...common, id: "B", provider: "SHOPEE" as const, weight: 3 },
    { ...common, id: "C", provider: "LAZADA" as const, weight: 10_000 },
  ];
  const profiles = [
    { provider: "SHOPEE", isEnabled: true, trafficWeight: 3 },
    { provider: "LAZADA", isEnabled: true, trafficWeight: 1 },
    { provider: "OTHER", isEnabled: true, trafficWeight: 10_000 },
  ] as const;
  // Exact strata instead of a flaky statistical tolerance. The third provider has no links.
  const counts = new Map<string, number>();
  for (let i = 0; i < 100; i++) {
    const pool = selectPlatformPool(links, profiles, () => i / 100);
    for (let j = 0; j < 4; j++) {
      const id = selectLink(pool, () => j / 4)?.id ?? "none";
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  check("provider weights 3:1 independent of link count and weight", counts.get("C") === 100);
  check("independent link weights 1:3 within Shopee", counts.get("A") === 75 && counts.get("B") === 225);
  check("no matching profile produces an empty pool", selectPlatformPool(links, [profiles[2]]).length === 0);
  check("no profiles cannot fall through to unrestricted links", selectPlatformPool(links, []).length === 0);
  check("missing provider excluded even with a large link weight",
    selectPlatformPool(links, [profiles[0]], () => 0.99).length === 2);
}

async function checkRoute(): Promise<void> {
  const { GET } = await import("@/app/r/[slug]/route");
  const db = getPrisma();
  const redis = getRedis();
  const key = "platform_split_enabled";
  const cacheKey = REDIS_KEY_PREFIX_SETTING + key;
  const geoKey = "geo_routing_mode";
  const geoSetting = await db.systemSetting.findUniqueOrThrow({ where: { key: geoKey } });
  if (typeof geoSetting.valueJson !== "string") throw new Error("Missing geo mode");
  const profileQuery = {
    where: { provider: { in: ["SHOPEE", "LAZADA"] } },
    orderBy: { provider: "asc" },
  } satisfies Prisma.PlatformProfileFindManyArgs;
  const [admin, setting, profiles, snapshot] = await Promise.all([
    db.adminUser.findFirstOrThrow({ select: { id: true } }),
    db.systemSetting.findUniqueOrThrow({ where: { key } }),
    db.platformProfile.findMany(profileQuery),
    snapshotRedisKeys(),
  ]);
  if (profiles.length !== 2 || typeof setting.valueJson !== "boolean") throw new Error("Missing seed");
  const slug = `probe-split-${randomUUID()}`;
  const actor = { actorId: admin.id, actorEmail: slug + "@example.invalid" };
  const cookie = mintVisitorValue();
  const visitorKey = deriveVisitorKey(cookie);
  const a = "https://example.org/shopee";
  const b = "https://example.org/lazada";
  const fallback = "https://example.org/fallback";
  const { campaignId, linkIds } = await ensureProbeCampaign(slug, [
    { label: "A", destinationUrl: a, weight: 100 },
    { label: "B", destinationUrl: b, weight: 0 },
  ]);

  async function serve(label: string, expected: string, country?: string): Promise<void> {
    const headers = browserHeaders(randomIp());
    if (country) headers.set("cf-ipcountry", country);
    headers.set("cookie", `${COOKIE_VISITOR_ID}=${cookie}`);
    const response = await GET(new Request(`http://localhost/r/${slug}`, { headers }), {
      params: Promise.resolve({ slug }),
    });
    check(label, response.status === 200 && (await response.text()).includes(expected));
  }
  function saved(result: { ok: boolean }): void {
    if (!result.ok) throw new Error("Admin write failed");
  }

  try {
    await db.campaign.update({ where: { id: campaignId }, data: { fallbackUrl: fallback } });
    await db.affiliateLink.update({ where: { id: linkIds[1]! }, data: { provider: "LAZADA" } });
    saved(await updateSetting(actor, geoKey, "OFF"));
    saved(await setPlatformEnabled(actor, "SHOPEE", false));
    saved(await setPlatformWeight(actor, "SHOPEE", 100));
    saved(await setPlatformEnabled(actor, "LAZADA", true));
    saved(await setPlatformWeight(actor, "LAZADA", 10));
    saved(await updateSetting(actor, key, false));
    await serve("split off ignores disabled provider", a);
    saved(await updateSetting(actor, key, true));
    await serve("disabled provider and zero-weight link both excluded", fallback);
    await db.affiliateLink.update({ where: { id: linkIds[1]! }, data: { weight: 5 } });
    await serve("split on routes to enabled Lazada", b);
    saved(await setPlatformWeight(actor, "LAZADA", 0));
    await serve("platform weight zero takes effect on next request", fallback);
    saved(await setPlatformEnabled(actor, "SHOPEE", true));
    await db.visitorSession.update({ where: { visitorKey }, data: { recentLinkIds: [linkIds[0]!] } });
    await serve("unseen link on zero-weight platform cannot hide recent Shopee", a);
    saved(await setPlatformEnabled(actor, "SHOPEE", false));
    saved(await setPlatformEnabled(actor, "LAZADA", false));
    await serve("all providers disabled use campaign fallback", fallback);
    const rows = await db.clickLog.findMany({ where: { campaignId }, select: { platform: true } });
    check("only real selections log the chosen provider", rows.length === 3 &&
      rows.filter((row) => row.platform === "SHOPEE").length === 2 &&
      rows.filter((row) => row.platform === "LAZADA").length === 1);

    await db.affiliateLink.update({ where: { id: linkIds[0]! }, data: { countryCode: "VN" } });
    saved(await setPlatformEnabled(actor, "LAZADA", true));
    saved(await setPlatformWeight(actor, "LAZADA", 10));
    saved(await updateSetting(actor, geoKey, "PREFER_LOCAL"));
    await serve("disabled local platform does not mask a global link", b, "VN");
    saved(await setPlatformEnabled(actor, "SHOPEE", true));
    await serve("exact match wins before platform draw", a, "vn");
    await serve("different country prefers global", b, "US");
    await serve("missing country prefers global", b);
    saved(await updateSetting(actor, geoKey, "STRICT_LOCAL"));
    await serve("unknown visitor cannot use global in strict", fallback, "XX");
    await serve("Tor is not a country", fallback, "T1");
    await serve("strict mode never sends a visitor to the wrong country", fallback, "US");
    saved(await updateSetting(actor, key, false));
    await serve("strict mode independent of platform split", a, "VN");
    await serve("strict excludes missing country even without split", fallback);
    saved(await updateSetting(actor, geoKey, "OFF"));
    await db.affiliateLink.update({ where: { id: linkIds[1]! }, data: { weight: 0 } });
    await serve("OFF ignores country", a, "US");
    saved(await updateSetting(actor, geoKey, "PREFER_LOCAL"));
    await serve("no local or global destination falls back", fallback, "US");
  } finally {
    // Preserve DB timestamps (UTC wall time) and remove only this probe's audit entries.
    try {
      await db.$transaction([
        ...profiles.map((row) => db.$executeRaw`
          UPDATE "PlatformProfile" SET "isEnabled" = ${row.isEnabled}, "trafficWeight" = ${row.trafficWeight},
            "updatedAt" = to_timestamp(${row.updatedAt.getTime() / 1000}) AT TIME ZONE 'UTC'
          WHERE "provider" = ${row.provider}::"ProviderType"`),
        db.$executeRaw`
          UPDATE "SystemSetting" SET "valueJson" = to_jsonb(${setting.valueJson}::boolean),
            "updatedById" = ${setting.updatedById},
            "updatedAt" = to_timestamp(${setting.updatedAt.getTime() / 1000}) AT TIME ZONE 'UTC'
          WHERE "key" = ${key}`,
        db.$executeRaw`
          UPDATE "SystemSetting" SET "valueJson" = to_jsonb(${geoSetting.valueJson}::text),
            "updatedById" = ${geoSetting.updatedById},
            "updatedAt" = to_timestamp(${geoSetting.updatedAt.getTime() / 1000}) AT TIME ZONE 'UTC'
          WHERE "key" = ${geoKey}`,
        db.adminAuditLog.deleteMany({ where: { actorEmail: actor.actorEmail } }),
      ]);
    } finally {
      try {
        await cleanupProbeCampaign(campaignId, [visitorKey]);
      } finally {
        await restoreRedisKeys(snapshot);
        for (const settingKey of [cacheKey, REDIS_KEY_PREFIX_SETTING + geoKey]) {
          const before = snapshot.get(settingKey);
          if (before?.value != null && before.ttl === -1) {
            await redis.set(settingKey, before.value);
          } else if (before?.value != null && before.ttl > 0) {
            await redis.set(settingKey, before.value, "EX", before.ttl);
          } else {
            await redis.del(settingKey);
          }
        }
      }
    }
  }
  const restored = await db.platformProfile.findMany(profileQuery);
  const restoredSetting = await db.systemSetting.findUnique({ where: { key } });
  const restoredGeo = await db.systemSetting.findUnique({ where: { key: geoKey } });
  check("restore geo setting including timestamp", JSON.stringify(geoSetting) === JSON.stringify(restoredGeo));
  check("restore platform profiles and switch including timestamps",
    JSON.stringify(profiles) === JSON.stringify(restored) &&
    JSON.stringify(setting) === JSON.stringify(restoredSetting));
}

checkDistribution();
checkRoute().catch((error: unknown) => {
  check(`integration or cleanup error (${error instanceof Error ? error.name : "unknown"})`, false);
}).finally(async () => {
  await Promise.all([disconnectPrisma(), disconnectRedis()]);
  console.log(`TOTAL=${total} FAILURES=${failures}`);
  process.exitCode = failures ? 1 : 0;
});
