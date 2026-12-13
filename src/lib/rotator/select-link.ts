// Weighted link selection — the one decision that turns a set of eligible affiliate links
// into the single link a visitor is sent to. Pure: no I/O, no crypto, no clock.

import type { LinkRole, PlatformProfile, ProviderType } from "@prisma/client";

/**
 * The minimal shape weighted selection reads. A Prisma `AffiliateLink` row satisfies it
 * structurally. Tags are filtered upstream and role is retained for logging.
 */
export type AffiliateLinkLike = {
  readonly id: string;
  readonly weight: number;
  readonly isActive: boolean;
  readonly archivedAt: Date | null;
  readonly role: LinkRole;
  readonly tags: readonly string[];
  readonly destinationUrl: string;
};

/** Each caller supplies only rows with positive integer weights. */
function draw<T>(rows: readonly T[], weight: (row: T) => number, random: () => number): T | null {
  const total = rows.reduce((sum, row) => sum + weight(row), 0);
  if (!(total > 0)) return null;
  let roll = random() * total;
  for (const row of rows) {
    roll -= weight(row);
    if (roll < 0) return row;
  }
  return rows[rows.length - 1] ?? null; // rounding at the upper boundary
}

type RoutingProfile = Pick<PlatformProfile, "provider" | "isEnabled" | "trafficWeight">;

/**
 * The route has already filtered by campaign, tags, URL integrity and link eligibility.
 * Draw one provider regardless of its number of links or their summed weights.
 * Visitor history applies inside the winner so repeated visits preserve the traffic split.
 */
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

/** The independent link draw uses only link weights. HUB and DEAL have equal priority. */
export function selectLink<T extends AffiliateLinkLike>(
  candidates: readonly T[],
  random = Math.random,
): T | null {
  const survivors = candidates.filter(
    (link) => link.isActive && link.archivedAt === null && link.weight > 0 && link.destinationUrl.trim() !== "",
  );
  return draw(survivors, (link) => link.weight, random);
}
