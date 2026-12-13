import Link from "next/link";
import { Icon } from "./Icon";
import { RouteCopy } from "./RouteCopy";
import { Badge } from "@/components/ui/Badge";
import { getPrisma } from "@/lib/db/prisma";

export async function RecentCampaigns() {
  const rows = await getPrisma().campaign.findMany({
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: 5,
    select: { name: true, slug: true, startAt: true, endAt: true, isActive: true, _count: { select: { links: true } } },
  }).catch(() => null);
  const now = new Date();
  return (
    <section className="overflow-hidden rounded-card border border-border bg-surface">
      <div className="flex items-center justify-between gap-2 p-5">
        <h2 className="font-semibold">Chiến dịch gần đây</h2>
        <Link className="inline-flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-accent hover:underline" href="/admin/campaigns">
          Xem tất cả <Icon name="arrow" size={15} />
        </Link>
      </div>
      {rows === null ? <p className="p-5 text-sm text-warn">Không tải được danh sách chiến dịch.</p> : rows.length === 0 ? (
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border p-5 text-sm text-content-muted">
          <p>Tạo chiến dịch đầu tiên để có địa chỉ chuyển hướng.</p>
          <Link className="text-accent" href="/admin/campaigns">Tạo chiến dịch →</Link>
        </div>
      ) : (
        <div className="overflow-x-auto">
          <table className="responsive-table w-full whitespace-nowrap text-left text-sm">
            <thead><tr>{["Chiến dịch", "Đường dẫn", "Liên kết", "Trạng thái"].map((label) => <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{rows.map((row) => {
              const state = !row.isActive ? "Đã tắt" : row.startAt && row.startAt > now ? "Đã lên lịch" : row.endAt && row.endAt < now ? "Đã kết thúc" : "Đang bật";
              return (
                <tr key={row.slug}>
                  <td data-label="Chiến dịch"><div className="min-w-0 flex items-center gap-3"><span className="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><Icon name="campaigns" size={16} /></span>
                    <span className="max-w-[22rem] truncate font-medium" title={row.name}>{row.name}</span></div></td>
                  <td data-label="Đường dẫn"><RouteCopy slug={row.slug} /></td>
                  <td data-label="Liên kết" className="tabular-nums">{row._count.links}</td>
                  <td data-label="Trạng thái"><Badge variant={state === "Đang bật" ? "ok" : state === "Đã lên lịch" ? "info" : "neutral"}>{state}</Badge></td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
      )}
    </section>
  );
}
