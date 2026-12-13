import { PageHeader } from "@/components/admin/PageHeader";
import { Guide } from "./Guide";

export const metadata = { title: "Hướng dẫn sử dụng | Proxy Affiliate" };

export default function GuidePage() {
  return (
    <>
      <PageHeader title="Hướng dẫn sử dụng" description="Tra cứu theo tính năng hoặc làm từng bước từ chiến dịch đầu tiên." />
      <Guide />
    </>
  );
}
