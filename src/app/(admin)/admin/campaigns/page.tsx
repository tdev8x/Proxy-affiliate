import { PageHeader } from "@/components/admin/PageHeader";
import { listCampaigns } from "@/lib/admin/campaigns";

import { CampaignsPanel } from "./CampaignsPanel";

export const dynamic = "force-dynamic";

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
