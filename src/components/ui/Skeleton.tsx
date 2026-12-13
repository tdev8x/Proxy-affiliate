import { cn } from "@/lib/ui/cn";

export interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className }: SkeletonProps) {
  return <div className={cn("animate-pulse rounded-card bg-surface-raised", className)} aria-hidden="true" />;
}
