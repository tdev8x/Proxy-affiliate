"use client";

import { useMemo, useState, type ReactNode } from "react";

import { EmptyState } from "@/components/ui/EmptyState";

export interface DataTableColumn<T> {
  readonly key: string;
  readonly header: string;
  readonly sortable?: boolean;
  readonly render: (row: T) => ReactNode;
}

export interface DataTableProps<T> {
  readonly columns: readonly DataTableColumn<T>[];
  readonly rows: readonly T[];
  readonly getRowKey: (row: T) => string;
  readonly emptyState?: ReactNode;
}

function compareValues(left: unknown, right: unknown): number {
  if (left instanceof Date && right instanceof Date) {
    return left.getTime() - right.getTime();
  }
  return String(left ?? "").localeCompare(String(right ?? ""), undefined, { numeric: true });
}

/**
 * Generic table. Sorting is CLIENT-SIDE and only reorders the rows of the current page —
 * the server paginates with a keyset cursor, so a global sort is not available here. The
 * column header title says so honestly: "Sắp xếp trong trang hiện tại".
 */
export function DataTable<T>({ columns, rows, getRowKey, emptyState }: DataTableProps<T>) {
  const [sortKey, setSortKey] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  const sortedRows = useMemo(() => {
    if (sortKey === null) {
      return [...rows];
    }
    const column = columns.find((candidate) => candidate.key === sortKey);
    if (column === undefined || column.sortable !== true) {
      return [...rows];
    }
    const factor = sortDir === "asc" ? 1 : -1;
    return [...rows].sort((left, right) => {
      const leftValue = (left as Record<string, unknown>)[sortKey];
      const rightValue = (right as Record<string, unknown>)[sortKey];
      return compareValues(leftValue, rightValue) * factor;
    });
  }, [columns, rows, sortKey, sortDir]);

  function toggleSort(key: string): void {
    if (sortKey === key) {
      setSortDir((current) => (current === "asc" ? "desc" : "asc"));
    } else {
      setSortKey(key);
      setSortDir("asc");
    }
  }

  if (rows.length === 0) {
    return (
      <>
        {emptyState ?? (
          <EmptyState
            title="Không có bản ghi"
            description="Thử thay đổi bộ lọc hoặc chọn khoảng thời gian khác."
          />
        )}
      </>
    );
  }

  return (
    <div tabIndex={0} role="region" aria-label="Bảng dữ liệu" className="overflow-x-auto rounded-card border border-border bg-surface">
      <table className="responsive-table w-full border-collapse text-left text-sm">
        <thead>
          <tr>
            {columns.map((column) => {
              const active = sortKey === column.key;
              const ariaSort: "ascending" | "descending" | "none" | undefined = column.sortable
                ? active
                  ? sortDir === "asc"
                    ? "ascending"
                    : "descending"
                  : "none"
                : undefined;
              return (
                <th
                  key={column.key}
                  scope="col"
                  aria-sort={ariaSort}
                  className="whitespace-nowrap border-b border-border px-4 py-2 text-xs font-semibold uppercase tracking-wide text-content-muted"
                >
                  {column.sortable ? (
                    <button
                      type="button"
                      onClick={() => toggleSort(column.key)}
                      title="Sắp xếp trong trang hiện tại"
                      aria-label={`Sắp xếp trong trang theo ${column.header}`}
                      className="inline-flex items-center gap-1 transition-colors hover:text-content"
                    >
                      {column.header}
                      <span aria-hidden="true">
                        {active ? (sortDir === "asc" ? "▲" : "▼") : "↕"}
                      </span>
                    </button>
                  ) : (
                    column.header
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {sortedRows.map((row) => (
            <tr
              key={getRowKey(row)}
              className="border-b border-border transition-colors last:border-b-0 hover:bg-surface-sunken"
            >
              {columns.map((column) => (
                <td key={column.key} data-label={column.header} className="whitespace-nowrap px-4 py-2 align-middle text-content">
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
