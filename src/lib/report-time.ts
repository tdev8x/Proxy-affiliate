// Shared by the client and server. Storage and the retention job stay UTC.
export const REPORT_TIME_ZONE = "Asia/Ho_Chi_Minh";
export const DAY_MS = 86_400_000;
const OFFSET_MS = 7 * 3_600_000;

export function vietnamMidnight(now: Date): Date {
  return new Date(Math.floor((now.getTime() + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS);
}

export function vietnamDateTime(value: Date): string {
  return new Date(value.getTime() + OFFSET_MS).toISOString().slice(0, 16);
}

export function fromVietnamInput(value: string, original?: Date | null): string {
  if (!value) return "";
  // Preserve seconds and milliseconds when an edit leaves the displayed minute unchanged.
  if (original && vietnamDateTime(new Date(original)) === value) return new Date(original).toISOString();
  return new Date(value + "+07:00").toISOString();
}
