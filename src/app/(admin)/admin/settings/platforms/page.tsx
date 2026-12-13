import { PageHeader } from "@/components/admin/PageHeader";
import { listPlatformProfiles } from "@/lib/admin/platforms";
import { getSettings } from "@/lib/settings/read";

import { PlatformsPanel } from "./PlatformsPanel";

export const dynamic = "force-dynamic";

export default async function PlatformsPage() {
  const profiles = await listPlatformProfiles();
  const settings = await getSettings(["platform_split_enabled"] as const);
  const splitEnabled = settings.platform_split_enabled;

  const banner = !splitEnabled ? (
    <div className="mb-5 rounded-card border border-border bg-surface-raised px-4 py-3 text-sm text-content-muted" role="status">
      Chia lưu lượng theo nền tảng đang <strong className="text-content">tắt</strong>. Hệ thống chọn trực tiếp
      theo trọng số liên kết và bỏ qua các thiết lập bên dưới. Bật tại{" "}
      <a href="/admin/settings" className="text-accent underline underline-offset-4">Cấu hình</a>.
    </div>
  ) : !profiles.some((profile) => profile.isEnabled && profile.trafficWeight > 0) ? (
    <div className="mb-5 rounded-card border border-border bg-surface-raised px-4 py-3 text-sm text-content" role="status">
      Đang bật chia lưu lượng nhưng chưa có nền tảng nào nhận được lượt truy cập. Hệ thống sẽ dùng
      phương án dự phòng cho đến khi bạn bật ít nhất một nền tảng có trọng số lớn hơn 0.
    </div>
  ) : (
    <div className="mb-5 rounded-card border border-ok bg-surface-raised px-4 py-3 text-sm text-content-muted" role="status">
      Chia lưu lượng theo nền tảng đang <strong className="text-content">bật</strong>. Hệ thống chọn nền tảng
      theo trọng số, sau đó chọn liên kết trong nền tảng đó. Nếu không có nền tảng đủ điều kiện,
      hệ thống dùng phương án dự phòng của chiến dịch.
    </div>
  );

  return (
    <>
      <PageHeader
        title="Nền tảng"
        description="Chỉ những nền tảng đang bật, có trọng số dương và có liên kết hợp lệ mới tham gia chia lưu lượng."
      />
      {banner}
      <PlatformsPanel rows={profiles} />
    </>
  );
}
