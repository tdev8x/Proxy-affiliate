import type { LinkRole, PlatformProfile, ProviderType } from "@prisma/client";

export type AffiliateLinkLike = {
  readonly id: string;
  readonly weight: number;
  readonly isActive: boolean;
  readonly archivedAt: Date | null;
  readonly role: LinkRole;
  readonly tags: readonly string[];
  readonly destinationUrl: string;
};

function draw<T>(rows: readonly T[], weight: (row: T) => number, random: () => number): T | null {
  const total = rows.reduce((sum, row) => sum + weight(row), 0);
  if (!(total > 0)) return null;
  let roll = random() * total;
  for (const row of rows) {
    roll -= weight(row);
    if (roll < 0) return row;
  }
  return rows[rows.length - 1] ?? null;
}

type RoutingProfile = Pick<PlatformProfile, "provider" | "isEnabled" | "trafficWeight">;

export function selectPlatformPool<T extends { provider: ProviderType }>(
  eligible: readonly T[],
  profiles: readonly RoutingProfile[],
  random = Math.random,
): T[] {
  const available = new Set(eligible.map((link) => link.provider));
  const choices = profiles.filter(
    (profile) => profile.isEnabled && profile.trafficWeight > 0 && available.has(profile.provider),
  );
  const winner = draw(choices, (profile) => profile.trafficWeight, random);
  return winner ? eligible.filter((link) => link.provider === winner.provider) : [];
}

export function selectLink<T extends AffiliateLinkLike>(
  candidates: readonly T[],
  random = Math.random,
): T | null {
  const survivors = candidates.filter(
    (link) => link.isActive && link.archivedAt === null && link.weight > 0 && link.destinationUrl.trim() !== "",
  );
  return draw(survivors, (link) => link.weight, random);
}
