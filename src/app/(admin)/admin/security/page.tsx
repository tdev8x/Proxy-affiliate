import { PageHeader } from "@/components/admin/PageHeader";
import { StatCard } from "@/components/admin/StatCard";
import { Card, CardBody } from "@/components/ui/Card";

import { getSecurityGauge } from "@/lib/admin/security";
import { getSettings } from "@/lib/settings/read";

import { FlushButton } from "./FlushButton";
import { SecurityTable } from "./SecurityTable";

export const dynamic = "force-dynamic";

/**
 * /admin/security — a LIVE gauge over the per-IP rate-limit counter families plus two bounded
 * write operations. This page is the ONLY place getSettings is called for this feature: the
 * live limits are read here and injected into the gauge service, so the service never warms
 * settings:* keys. Auth is the (admin) layout's job; no searchParams, no pagination — this is
 * a bounded instant snapshot, not a keyset browser.
 */
export default async function SecurityPage() {
  const settings = await getSettings(["ip_rate_limit_min", "ip_rate_limit_day"]);
  const limits = { min: settings.ip_rate_limit_min, day: settings.ip_rate_limit_day };

  const gauge = await getSecurityGauge(limits);

  const minCount = gauge.rows.filter((row) => row.window === "min").length;
  const dayCount = gauge.rows.filter((row) => row.window === "day").length;
  const overLimitCount = gauge.rows.filter((row) => row.overLimit).length;

  return (
    <>
      <PageHeader
        title="Chống bot"
        description="Theo dõi tần suất truy cập theo IP và gỡ chặn khi cần."
      />
      <p className="mb-4 text-sm text-content-muted">
        Dữ liệu tức thời trên RAM — không lưu lịch sử
      </p>

      {gauge.degraded ? (
        <Card className="mb-4 border-warn">
          <CardBody>
            <p className="text-sm text-warn">Redis không khả dụng — không đọc được bộ đếm.</p>
          </CardBody>
        </Card>
      ) : null}

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard
          icon="logs" label="IP trong phút"
          value={gauge.degraded ? "—" : String(minCount)}
          hint={`Ngưỡng ${limits.min}/phút`}
        />
        <StatCard
          icon="calendar" color="blue" label="IP trong ngày"
          value={gauge.degraded ? "—" : String(dayCount)}
          hint={`Ngưỡng ${limits.day}/ngày`}
        />
        <StatCard
          icon="security" color="amber" label="Bộ đếm vượt ngưỡng"
          value={gauge.degraded ? "—" : String(overLimitCount)}
          tone={overLimitCount > 0 ? "warn" : "default"}
          hint={`Ngưỡng ${limits.min}/phút · ${limits.day}/ngày`}
        />
      </div>

      {gauge.truncated ? (
        <p className="mb-3 text-xs text-content-muted">
          Đang hiển thị 200 bộ đếm đầu tiên.
        </p>
      ) : null}

      <SecurityTable rows={gauge.rows} limits={limits} />

      <div className="mt-4 flex justify-end">
        <FlushButton disabled={gauge.degraded || (gauge.totalKeys === 0 && !gauge.truncated)} />
      </div>
    </>
  );
}
