import { PageHeader } from "@/components/admin/PageHeader";
import { getSettings } from "@/lib/settings/read";
import { SETTING_KEYS } from "@/lib/settings/registry";

import { MaintenancePanel } from "./MaintenancePanel";
import { SafeModeCard } from "./SafeModeCard";
import { SettingsForm } from "./SettingsForm";

export const dynamic = "force-dynamic";

/**
 * /admin/settings (A6b.2) — the 15-key settings editor plus the two D44 maintenance controls.
 *
 * Auth is the (admin) layout's job: the whole segment is gated by verifySessionCookie there, so
 * this page neither reads the cookie nor calls assertAdmin. Every Server Action behind the
 * controls performs its own assertAdmin("setting.write") gate, so this page adds no auth call.
 *
 * The page now reads settings on the server on every request (force-dynamic) and passes the
 * plain primitives to the client form. The actions gate themselves; nothing here is a write path.
 */
export default async function SettingsPage() {
  const settings = await getSettings(SETTING_KEYS);

  return (
    <>
      <PageHeader
        title="Cấu hình"
        description="Điều chỉnh cách xử lý lưu lượng, chuyển hướng và bảo trì dữ liệu."
      />
      <nav className="mb-5 flex flex-wrap gap-2 text-[13px] text-content-muted" aria-label="Đến mục cấu hình">
        {Object.entries({ safety: "An toàn", interstitial: "Trang chuyển tiếp", traffic: "Lưu lượng", bridge: "Token", rotator: "Định tuyến", maintenance: "Bảo trì" }).map(([id, label]) => (
          <a key={id} className="rounded-lg border border-border bg-surface px-3 py-2 hover:text-accent" href={`#${id}`}>{label}</a>
        ))}
      </nav>
      <div className="space-y-6">
        <div id="safety">
          <SafeModeCard
            enabled={settings.safe_mode_enabled}
            untilEpochSeconds={settings.safe_mode_until}
          />
        </div>
        <SettingsForm snapshot={settings} />
        <div id="maintenance"><MaintenancePanel /></div>
      </div>
    </>
  );
}
