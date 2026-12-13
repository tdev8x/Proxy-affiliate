// Campaign scheduling and tag matching — the pure predicates the /r/[slug] handler needs
// before it may serve a link. No I/O, no environment access, no Date.now(): the caller
// passes the instant to compare against, so both functions are total and unit-testable.

/**
 * The minimal campaign shape window evaluation reads. Declared structurally so this module
 * imports nothing (not even a Prisma type) and stays trivially testable.
 */
export type CampaignWindow = {
  readonly startAt: Date | null;
  readonly endAt: Date | null;
};

/**
 * Is `now` inside the campaign's active window?
 *
 * - null startAt => no lower bound; null endAt => no upper bound.
 * - Both bounds are INCLUSIVE: now == startAt is inside, now == endAt is inside.
 *
 * TIMEZONE IS DELIBERATELY NOT CONSULTED HERE. `startAt`/`endAt` are stored as absolute
 * UTC instants (Postgres timestamptz), so the comparison is a plain instant comparison
 * and correctness cannot depend on the campaign's `timezone` label. That timezone governs
 * the admin display and the day boundary used when DailyStat rows are bucketed — an
 * accounting concern — not whether a click falls inside the window right now. Applying it
 * here would shift the window for no reason and make the schedule depend on the reading
 * server's locale.
 */
export function isWithinWindow(campaign: CampaignWindow, now: Date): boolean {
  const instant = now.getTime();
  if (campaign.startAt !== null && instant < campaign.startAt.getTime()) {
    return false;
  }
  if (campaign.endAt !== null && instant > campaign.endAt.getTime()) {
    return false;
  }
  return true;
}

/**
 * Should a link with `linkTags` be a candidate when the campaign declares `preferredTags`?
 *
 * - An empty preferredTags means "no tag filtering" and admits every link.
 * - Otherwise the link is admitted when its tags intersect the preferred set (non-empty).
 * - Comparison is CASE-SENSITIVE EXACT string equality; nothing is normalised, so "Deal"
 *   and "deal" are different tags by design.
 */
export function matchesTags(
  linkTags: readonly string[],
  preferredTags: readonly string[],
): boolean {
  if (preferredTags.length === 0) {
    return true;
  }
  for (const tag of linkTags) {
    if (preferredTags.includes(tag)) {
      return true;
    }
  }
  return false;
}
