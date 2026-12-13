import { getEnv } from "@/lib/config/env";
import { getPrisma } from "@/lib/db/prisma";
import { DAY_MS, REPORT_TIME_ZONE, vietnamMidnight } from "@/lib/report-time";
import { getSettings } from "@/lib/settings/read";

export const DASHBOARD_BUCKET_TZ = REPORT_TIME_ZONE;

export type DashboardWindow = 7 | 14 | 30;

export type DashboardMetrics = {
  clicks: number;
  visitors: number;
  conversions: number;
  landingViews: number;
  chart: number[];
  degraded: boolean;
};

export type RetentionHealth = {
  rowCount: number;
  oldestCreatedAt: string | null;
  oldestAgeDays: number;
  overRetention: boolean;
  degraded: boolean;
};

export type DashboardFunnel = {
  request: number;
  landingView: number;
  redirect: number;
  degraded: boolean;
};

export type DashboardData = DashboardMetrics & {
  window: DashboardWindow;
  windowStart: string;
  retentionDays: number;
  bucketTimezone: typeof DASHBOARD_BUCKET_TZ;
  funnel: DashboardFunnel;
  safeModeEnabled: boolean;
  safeModeUntil: number;
  retention: RetentionHealth;
};

const WINDOWS: readonly DashboardWindow[] = [7, 14, 30];

export function parseDashboardWindow(value: unknown): DashboardWindow {
  if (typeof value === "number" && Number.isInteger(value) && WINDOWS.includes(value as DashboardWindow)) {
    return value as DashboardWindow;
  }
  if (typeof value === "string" && /^(7|14|30)$/.test(value)) {
    return Number(value) as DashboardWindow;
  }
  return 7;
}

export function dashboardWindowStart(now: Date, days: DashboardWindow): Date {
  return new Date(vietnamMidnight(now).getTime() - (days - 1) * DAY_MS);
}

function emptyMetrics(degraded = false): DashboardMetrics {
  return { clicks: 0, visitors: 0, conversions: 0, landingViews: 0, chart: [], degraded };
}

type Bucket = { day: number | null; clicks: bigint; visitors: bigint; redirects: bigint; views: bigint };

// One statement gives the cards, chart and funnel the same snapshot. GROUPING SETS
// counts unique sessions over the whole period, including visitors active on multiple days.
// ClickLog.createdAt is a timestamp without time zone storing UTC. Bind UTC wall times
// explicitly so neither the database connection nor the Node process selects the day.
export async function getDashboardMetrics(
  days: DashboardWindow,
  now = new Date(),
): Promise<DashboardMetrics> {
  const window = parseDashboardWindow(days);
  try {
    const start = dashboardWindowStart(now, window).toISOString().slice(0, -1);
    const end = now.toISOString().slice(0, -1);
    const rows = await getPrisma().$queryRaw<Bucket[]>`
      SELECT day,
        COUNT(*) FILTER (WHERE stage = 'REQUEST') AS clicks,
        COUNT(DISTINCT "visitorSessionId") FILTER (WHERE stage = 'REQUEST') AS visitors,
        COUNT(*) FILTER (WHERE stage = 'LANDING_VIEW') AS views,
        COUNT(*) FILTER (WHERE stage = 'REDIRECT') AS redirects
      FROM (
        SELECT FLOOR(EXTRACT(EPOCH FROM ("createdAt" - ${start}::timestamp)) / 86400)::int AS day,
               stage, "visitorSessionId"
        FROM "ClickLog"
        WHERE "isValid" AND "createdAt" BETWEEN ${start}::timestamp AND ${end}::timestamp
      ) AS events
      GROUP BY GROUPING SETS ((day), ())
    `;
    const total = rows.find(row => row.day === null);
    if (!total) return emptyMetrics(true);
    const chart = Array<number>(window).fill(0);
    for (const row of rows) {
      if (row.day !== null) chart[row.day] = Number(row.clicks);
    }
    return {
      clicks: Number(total.clicks), visitors: Number(total.visitors), conversions: Number(total.redirects),
      landingViews: Number(total.views), chart, degraded: false,
    };
  } catch {
    return emptyMetrics(true);
  }
}

function funnelFrom(metrics: DashboardMetrics): DashboardFunnel {
  return {
    request: metrics.clicks, landingView: metrics.landingViews,
    redirect: metrics.conversions, degraded: metrics.degraded,
  };
}

export async function getDashboardFunnel(days: DashboardWindow, now = new Date()): Promise<DashboardFunnel> {
  return funnelFrom(await getDashboardMetrics(days, now));
}

export function redirectRate(metrics: DashboardMetrics): number | null {
  if (metrics.degraded || !metrics.clicks || (!metrics.landingViews && !metrics.conversions)) return null;
  return metrics.conversions / metrics.clicks;
}

export async function getRetentionHealth(now = new Date()): Promise<RetentionHealth> {
  try {
    const [rowCount, oldest] = await Promise.all([
      getPrisma().clickLog.count(),
      getPrisma().clickLog.findFirst({ orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    ]);
    const oldestAgeDays = oldest === null ? 0 : Math.max(0, Math.floor((now.getTime() - oldest.createdAt.getTime()) / DAY_MS));
    const retentionDays = getEnv().CLICK_LOG_RETENTION_DAYS;
    return {
      rowCount,
      oldestCreatedAt: oldest?.createdAt.toISOString() ?? null,
      oldestAgeDays,
      overRetention: oldest !== null && oldestAgeDays > retentionDays,
      degraded: false,
    };
  } catch {
    return { rowCount: 0, oldestCreatedAt: null, oldestAgeDays: 0, overRetention: false, degraded: true };
  }
}

export async function getDashboardData(days: unknown, now = new Date()): Promise<DashboardData> {
  const window = parseDashboardWindow(days);
  const [metrics, retention, settings] = await Promise.all([
    getDashboardMetrics(window, now),
    getRetentionHealth(now),
    getSettings(["safe_mode_enabled", "safe_mode_until"]),
  ]);
  return {
    ...metrics,
    window,
    windowStart: dashboardWindowStart(now, window).toISOString(),
    bucketTimezone: DASHBOARD_BUCKET_TZ,
    funnel: funnelFrom(metrics),
    retentionDays: getEnv().CLICK_LOG_RETENTION_DAYS,
    safeModeEnabled: settings.safe_mode_enabled && (settings.safe_mode_until === 0 || settings.safe_mode_until > Math.floor(now.getTime() / 1000)),
    safeModeUntil: settings.safe_mode_until,
    retention,
  };
}

export function conversionLabel(metrics: Pick<DashboardMetrics, "clicks" | "conversions">): string {
  if (metrics.clicks === 0) return "—";
  return `${metrics.conversions} / ${metrics.clicks} (${((metrics.conversions / metrics.clicks) * 100).toFixed(1)}%)`;
}
