import { PageHeader } from "@/components/admin/PageHeader";
import { StatCard } from "@/components/admin/StatCard";
import { Card, CardBody } from "@/components/ui/Card";

import { listChangelog } from "@/lib/admin/changelog";

import { ChangelogTable } from "./ChangelogTable";

export const dynamic = "force-dynamic";

const SANITIZE_NOTE =
  "HTML được làm sạch phía máy chủ khi lưu — chỉ giữ thẻ trong danh sách cho phép.";

/**
 * /admin/changelog — the PublicChangelog CRUD surface (A8d).
 *
 * Auth is the (admin) layout's job: the whole segment is gated by verifySessionCookie there,
 * so this page neither reads the session cookie nor calls assertAdmin. Every Server Action
 * behind ChangelogTable performs its own assertAdmin("changelog.write") gate.
 *
 * The page reads via listChangelog() only — no settings, no Redis, no searchParams, no
 * pagination. Volume is tiny, so the 100-row cap plus an honest "truncated" note is enough.
 * These rows are PUBLIC-facing announcements, so the description and note make that explicit.
 */
export default async function ChangelogPage() {
  const { rows, truncated, degraded } = await listChangelog();

  const publishedCount = rows.filter((row) => row.isPublished).length;
  const draftCount = rows.length - publishedCount;

  return (
    <>
      <PageHeader
        title="Thông báo"
        description="Soạn và quản lý thông báo bảo trì, cập nhật hoặc thay đổi dịch vụ."
      />

      <p className="mb-4 text-sm text-content-muted">{SANITIZE_NOTE}</p>

      {degraded ? (
        <Card className="mb-4 border-warn">
          <CardBody>
            <p className="text-sm text-warn">
              Không đọc được dữ liệu changelog từ cơ sở dữ liệu — đang hiển thị danh sách rỗng.
            </p>
          </CardBody>
        </Card>
      ) : null}

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <StatCard icon="changelog" label="Tổng thông báo" value={degraded ? "—" : String(rows.length)} hint="Tối đa 100 bản ghi mới nhất" />
        <StatCard icon="check" color="blue" label="Đã xuất bản" value={degraded ? "—" : String(publishedCount)} tone="default" />
        <StatCard icon="audit" color="purple" label="Bản nháp" value={degraded ? "—" : String(draftCount)} />
      </div>

      {truncated ? (
        <p className="mb-3 text-xs text-content-muted">Chỉ hiển thị 100 bản ghi mới nhất.</p>
      ) : null}

      <ChangelogTable rows={rows} />
    </>
  );
}
