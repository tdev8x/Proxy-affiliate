import Link from "next/link";
import { Suspense } from "react";

import { Icon } from "@/components/admin/Icon";
import { PageHeader } from "@/components/admin/PageHeader";
import { RecentCampaigns } from "@/components/admin/RecentCampaigns";
import { SafeModeBanner } from "@/components/admin/SafeModeBanner";
import { StatCard } from "@/components/admin/StatCard";
import { BarChart } from "@/components/charts/BarChart";
import { FunnelChart } from "@/components/charts/FunnelChart";
import { Skeleton } from "@/components/ui/Skeleton";
import { getDashboardData, redirectRate } from "@/lib/admin/dashboard";
import { computeFunnelStages, buildDayLabels } from "@/lib/admin/chart-metrics";

export const dynamic = "force-dynamic";

const WINDOWS = [7, 14, 30] as const;
type SearchParams = Record<string, string | string[] | undefined>;

export default async function AdminDashboardPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const data = await getDashboardData((await searchParams).days);
  const count = (n: number) => data.degraded ? "—" : n.toLocaleString("vi-VN");
  const ratio = redirectRate(data);
  const rate = ratio === null ? "—" : ratio.toLocaleString("vi-VN", { style: "percent", maximumFractionDigits: 1 });
  const { retention } = data;
  return (
    <>
      <PageHeader title="Tổng quan" description="Theo dõi lưu lượng và hiệu suất chuyển hướng của các chiến dịch."
        actions={
          <nav aria-label="Khoảng thời gian" className="flex items-center gap-1 rounded-xl border border-border bg-surface p-1 text-[13px] font-medium text-content-muted">
            <Icon name="calendar" size={16} className="mx-2" />
            {WINDOWS.map((days) => (
              <Link key={days} href={`/admin?days=${days}`} scroll={false} aria-current={data.window === days ? "page" : undefined}
                className="rounded-lg px-3 py-2 transition-colors hover:text-content aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent">
                {days} ngày
              </Link>
            ))}
          </nav>
        } />
      <SafeModeBanner enabled={data.safeModeEnabled} untilEpochSeconds={data.safeModeUntil} />
      {data.degraded && <p role="alert" className="mb-4 rounded-lg bg-warn-soft p-3 text-sm text-warn">Không đọc được thống kê. Hãy tải lại dữ liệu.</p>}
      {data.window > data.retentionDays && <p role="status" className="mb-4 rounded-lg bg-warn-soft p-3 text-sm text-warn">
        Nhật ký được lưu {data.retentionDays} ngày. Số liệu trong kỳ {data.window} ngày có thể thiếu những ngày đầu.
      </p>}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 min-[1180px]:grid-cols-4">
        <StatCard icon="click" label="Lượt click" value={count(data.clicks)} hint="Yêu cầu hợp lệ" sparkline={data.chart} />
        <StatCard icon="visitors" color="blue" label="Khách truy cập" value={count(data.visitors)} hint="Phiên khách duy nhất" />
        <StatCard icon="redirect" color="purple" label="Chuyển hướng" value={count(data.conversions)} hint="Ghi nhận qua API claim" />
        <StatCard icon="percent" color="amber" label="Tỷ lệ chuyển hướng" value={rate} hint="Chuyển hướng / click hợp lệ" />
      </div>
      <div className="my-5 grid items-stretch gap-5 min-[1180px]:grid-cols-[1.5fr_1fr] xl:grid-cols-[1.75fr_1fr]">
        <section className="min-w-0 rounded-card border border-border bg-surface p-5">
          <div className="mb-7 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-semibold">Lưu lượng theo ngày</h2>
            <Link href="/admin/logs" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-accent hover:underline">Nhật ký click <Icon name="arrow" size={15} /></Link>
          </div>
          {data.degraded ? <p className="text-sm text-warn">Biểu đồ tạm thời không khả dụng.</p> : (
            <BarChart points={data.chart} labels={buildDayLabels(data.windowStart, data.chart.length)} timezoneLabel={data.bucketTimezone} />
          )}
        </section>
        <section className="flex min-w-0 flex-col rounded-card border border-border bg-surface p-5">
          <h2 className="mb-6 font-semibold">Luồng chuyển hướng</h2>
          {data.funnel.degraded ? <p className="text-sm text-warn">Không thể tải dữ liệu chuyển hướng.</p>
            : <FunnelChart stages={computeFunnelStages(data.funnel)} />}
          <div className="mt-auto pt-5">
            <p className="border-t border-border pt-3 text-xs leading-5 text-content-muted">
              Chế độ trực tiếp chỉ ghi nhận click. Tỷ lệ tính trên tất cả click hợp lệ và chỉ hiển thị khi có dữ liệu nhận liên kết hoặc chuyển hướng. Đây không phải tỷ lệ đơn hàng.
            </p>
          </div>
        </section>
      </div>
      <Suspense fallback={<Skeleton className="h-40 w-full" />}><RecentCampaigns /></Suspense>
      <div className="mt-5 flex flex-wrap items-center gap-2 text-xs leading-5 text-content-subtle">
        <Icon name="database" size={15} />
        {retention.degraded ? "Không đọc được trạng thái lưu trữ." :
          `Nhật ký có ${retention.rowCount.toLocaleString("vi-VN")} bản ghi${retention.rowCount ? ` · Bản ghi cũ nhất cách đây ${retention.oldestAgeDays} ngày` : ""}`}
        {retention.overRetention && <Link className="text-warn underline" href="/admin/settings#maintenance">Có bản ghi quá hạn lưu trữ</Link>}
      </div>
    </>
  );
}
