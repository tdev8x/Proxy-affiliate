/**
 * Open-redirect guard for the `next` parameter. Pure and dependency-free so the Server
 * Component (page.tsx) and the Server Action (actions.ts) import THIS single copy.
 *
 * A value starting with "//" is protocol-relative and a backslash can be normalised to
 * "//" by some servers, so both are rejected. Anything else that is not a site-relative
 * path falls back to /admin.
 */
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
