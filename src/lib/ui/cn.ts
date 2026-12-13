/**
 * Joins truthy class-name strings. Zero dependencies (no clsx / tailwind-merge).
 * Pure and server-safe: usable from both Server and Client Components.
 */
export function cn(...classes: Array<string | false | null | undefined>): string {
  return classes.filter(Boolean).join(" ");
}
