const paths = {
  overview: "M3 3h7v7H3zM14 3h7v4h-7zM14 11h7v10h-7zM3 14h7v7H3z",
  campaigns: "M3 10v4a2 2 0 0 0 2 2h4l10 4V4L9 8H5a2 2 0 0 0-2 2ZM9 8v8m-4 0 1 5h4l-1-5m13-6v4",
  links: "M10 13a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-2 2M14 11a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l2-2",
  logs: "M2 12h5l3-9 4 18 3-9h5",
  visitors: "M15 21v-2a5 5 0 0 0-5-5H7a5 5 0 0 0-5 5v2M8.5 10a3.5 3.5 0 1 0 0-7 3.5 3.5 0 1 0 0 7ZM16 3a3.5 3.5 0 0 1 0 7m2 5c3 1 4 3 4 6",
  security: "M12 3l8 3v6c0 5-4 8-8 9-4-1-8-4-8-9V6l8-3ZM8.5 12l2.5 2.5 4.5-5",
  guide: "M12 6Q7 3 2 5v15q5-2 10 1 5-3 10-1V5Q17 3 12 6v15M5 9l4 1m6 0 4-1",
  settings: "M3 6h3m4 0h11M3 12h11m4 0h3M3 18h5m4 0h9M6 4h4v4H6zM14 10h4v4h-4zM8 16h4v4H8z",
  platforms: "M12 3l10 5-10 5L2 8l10-5ZM2 12l10 5 10-5M2 16l10 5 10-5",
  audit: "M3 4v5h5M3 9a9 9 0 1 1 0 6m9-8v5l3 2",
  changelog: "M5 3h11l4 4v14H5zM15 3v5h5M9 12h7M9 16h5",
  menu: "M3 6h18M3 12h18M3 18h18",
  panel: "M3 4h18v16H3zM9 4v16",
  close: "M6 6l12 12M6 18 18 6",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  next: "m9 6 6 6-6 6",
  search: "M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0ZM16 16l5 5",
  refresh: "M20 5v5h-5M4 19v-5h5M20 10A8.3 8.3 0 0 0 5 7m-1 7a8.3 8.3 0 0 0 15 3",
  calendar: "M3 5h18v16H3zM3 10h18M8 3v4m8-4v4",
  click: "m8 8 13 5-6 2-2 6L8 8ZM5 5 3 3m5 0V1M3 8H1m12-3 2-2M5 13l-2 2",
  redirect: "M4 19v-5a6 6 0 0 1 6-6h10m-5-5 5 5-5 5",
  percent: "M5 19 19 5M9 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm11 10a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  database: "M4 6a8 3 0 1 0 16 0 8 3 0 1 0-16 0Zm0 0v12a8 3 0 0 0 16 0V6M4 12a8 3 0 0 0 16 0",
  logout: "M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5",
  copy: "M9 9h11v12H9zM5 15H3V3h11v2",
  check: "m4 12 5 5L20 6",
  plus: "M5 12h14M12 5v14",
  chart: "M4 20V9m8 11V4m8 16v-7",
};

export type IconName = keyof typeof paths;

export function Icon({ name, size = 18, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg aria-hidden="true" width={size} height={size} className={className} viewBox="0 0 24 24"
      fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      <path d={paths[name]} />
    </svg>
  );
}

export function Brand({ compact = false }: { compact?: boolean }) {
  return (
    <span className="inline-flex items-center gap-2.5 whitespace-nowrap text-xl font-bold tracking-tight" aria-label="Pryx Aff">
      <svg aria-hidden="true" width="33" height="33" viewBox="0 0 36 36" fill="none">
        <rect width="36" height="36" rx="10" className="fill-accent" />
        <path d="M7 25 20 12H10l4-4h15v15l-4 4V16L13 28H7Z" fill="#0b1919" />
        <path d="M17 28h5l-2.5-3Z" fill="#0b1919" />
      </svg>
      {!compact && <span>Pryx<span className="text-accent"> Aff</span></span>}
    </span>
  );
}
