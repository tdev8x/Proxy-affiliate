import { PageHeader } from "@/components/admin/PageHeader";
import { listCampaigns } from "@/lib/admin/campaigns";

import { CampaignsPanel } from "./CampaignsPanel";

export const dynamic = "force-dynamic";

/**
 * /admin/campaigns — the operator campaign list (A4b).
 *
 * Auth is the (admin) layout's job: the whole segment is gated by verifySessionCookie there,
 * so this page neither reads the session cookie nor calls assertAdmin. Every Server Action
 * behind CampaignsPanel performs its own assertAdmin("campaign.write") gate.
 *
 * The page reads campaigns server-side via the verified read model and hands exactly the
 * CAMPAIGN_ROW_KEYS fields to the client panel. Dates cross the RSC boundary as ISO strings.
 */
export default async function CampaignsPage() {
  const rows = await listCampaigns();

  return (
    <>
      <PageHeader
        title="Chiến dịch"
        description="Quản lý đường dẫn chuyển hướng, lịch chạy và liên kết dự phòng."
      />
      <CampaignsPanel rows={rows} />
    </>
  );
}
