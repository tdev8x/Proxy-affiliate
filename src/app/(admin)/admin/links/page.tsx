import { listCampaigns } from "@/lib/admin/campaigns";
import { listLinks } from "@/lib/admin/links";
import { PageHeader } from "@/components/admin/PageHeader";

import { LinksPanel } from "./LinksPanel";

export const dynamic = "force-dynamic";

export default async function LinksPage() {
  const campaigns = await listCampaigns();

  const allLinks = (await Promise.all(campaigns.map((campaign) => listLinks(campaign.id)))).flat();

  const campaignSlugById = new Map<string, string>();
  for (const campaign of campaigns) {
    campaignSlugById.set(campaign.id, campaign.slug);
  }

  const rows: import("./LinksPanel").LinkRowView[] = allLinks.map((row) => ({
    ...row,
    campaignSlug: campaignSlugById.get(row.campaignId) ?? "",
  }));

  const campaignOptions = campaigns.map((campaign) => ({
    id: campaign.id,
    slug: campaign.slug,
    name: campaign.name,
  }));

  return (
    <>
      <PageHeader
        title="Kho liên kết"
        description="Quản lý đích đến và trọng số của từng liên kết affiliate."
      />
      <LinksPanel rows={rows} campaigns={campaignOptions} />
    </>
  );
}
