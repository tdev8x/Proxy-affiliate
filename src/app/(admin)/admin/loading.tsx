import { Skeleton } from "@/components/ui/Skeleton";

export default function AdminLoading() {
  return (
    <div role="status" aria-label="Đang tải tổng quan">
      <Skeleton className="mb-6 h-14 w-60" />
      <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
        {[0,1,2,3].map((n) => <Skeleton key={n} className="h-36 w-full" />)}
      </div>
      <div className="my-5 grid gap-5 xl:grid-cols-[1.75fr_1fr]">
        <Skeleton className="h-[340px]" /><Skeleton className="h-[340px]" />
      </div>
      <Skeleton className="h-40" />
    </div>
  );
}
