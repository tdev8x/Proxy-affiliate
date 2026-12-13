import { Skeleton } from "@/components/ui/Skeleton";

const FILTER_SKELETONS = [0, 1, 2, 3, 4, 5];
const ROW_SKELETONS = [0, 1, 2, 3, 4, 5, 6, 7];
const CELL_SKELETONS = [0, 1, 2, 3, 4, 5, 6, 7];

export default function LogsLoading() {
  // This route is the dashboard's query chokepoint: a heavy /admin/logs query can take a
  // while, so the segment renders this table skeleton while the RSC streams in.
  return (
    <>
      <div className="mb-6">
        <Skeleton className="h-6 w-40" />
        <Skeleton className="mt-2 h-4 w-72" />
      </div>

      <div className="mb-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {FILTER_SKELETONS.map((n) => (
          <Skeleton key={n} className="h-16 w-full" />
        ))}
      </div>

      <div className="overflow-hidden rounded-card border border-border bg-surface">
        <div className="border-b border-border px-4 py-2">
          <Skeleton className="h-4 w-32" />
        </div>
        <div className="flex flex-col">
          {ROW_SKELETONS.map((row) => (
            <div key={row} className="flex gap-3 border-b border-border px-4 py-3 last:border-b-0">
              {CELL_SKELETONS.map((cell) => (
                <Skeleton key={cell} className="h-4 flex-1" />
              ))}
            </div>
          ))}
        </div>
      </div>

      <div className="mt-4 flex items-center gap-2 border-t border-border pt-3">
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-24" />
        <Skeleton className="ml-auto h-4 w-32" />
      </div>
    </>
  );
}
