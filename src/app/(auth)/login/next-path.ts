export const DEFAULT_NEXT_PATH = "/admin";

export function sanitizeNext(raw: string): string {
  if (raw.length === 0) {
    return DEFAULT_NEXT_PATH;
  }
  if (raw.startsWith("/") && !raw.startsWith("//") && !raw.includes("\\")) {
    return raw;
  }
  return DEFAULT_NEXT_PATH;
}
