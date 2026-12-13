import { listCampaigns } from "@/lib/admin/campaigns";
import { listLinks } from "@/lib/admin/links";
import { PageHeader } from "@/components/admin/PageHeader";

import { LinksPanel } from "./LinksPanel";

export const dynamic = "force-dynamic";

/**
 * /admin/links — the operator affiliate link list (A5c), mirroring /admin/campaigns (A4b).
 *
 * Auth is the (admin) layout's job: the whole segment is gated by verifySessionCookie there,
 * so this page neither reads the session cookie nor calls assertAdmin. Every Server Action
 * behind LinksPanel performs its own assertAdmin("link.write") gate.
 *
 * The page reads campaigns and their links server-side via the verified read model and hands
 * exactly the LINK_ROW_KEYS fields (plus campaignSlug for the join) to the client panel.
 * Dates cross the RSC boundary as ISO strings. urlHash never reaches the UI.
 */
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
