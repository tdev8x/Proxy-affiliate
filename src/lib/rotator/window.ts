export type CampaignWindow = {
  readonly startAt: Date | null;
  readonly endAt: Date | null;
};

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
