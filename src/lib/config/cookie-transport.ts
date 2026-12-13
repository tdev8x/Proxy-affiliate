import { getEnv } from "@/lib/config/env";

export function requiresSecureCookie(headers: Pick<Headers, "get">, env = getEnv()): boolean {
  if (env.NODE_ENV !== "production") return false;
  const host = headers.get("host")?.toLowerCase();
  if (!host || !env.TAILSCALE_HTTP_HOSTS.includes(host)) return true;
  if (headers.get("cf-ray") || headers.get("cf-connecting-ip")) return true;
  const proto = headers.get("x-forwarded-proto");
  if (proto && proto !== "http") return true;
  const origin = headers.get("origin");
  return !!origin && origin !== "http://" + host;
}
