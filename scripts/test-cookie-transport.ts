import { strict as assert } from "node:assert";
import { test } from "node:test";
import { requiresSecureCookie } from "../src/lib/config/cookie-transport";
import { getEnv } from "../src/lib/config/env";

const ip = "100.100.10.20:3211";
const dns = "server.tail-example.ts.net:3211";
Object.assign(process.env, {
  NODE_ENV: "production",
  APP_BASE_URL: "https://aff.example.com",
  DATABASE_URL: "postgresql://localhost/test",
  REDIS_URL: "redis://localhost:6379",
  ADMIN_SESSION_SECRET: "a".repeat(32),
  LINK_TOKEN_SECRET: "b".repeat(32),
  VISITOR_COOKIE_SECRET: "c".repeat(32),
  TAILSCALE_HTTP_HOSTS: ip + ", " + dns,
});

test("only configured tailnet hosts with the right port accept HTTP cookies", () => {
  for (const host of [ip, dns]) {
    const headers = new Headers({ host, origin: "http://" + host });
    assert.equal(requiresSecureCookie(headers), false);
    assert.equal(requiresSecureCookie(headers, { ...getEnv(), TAILSCALE_HTTP_HOSTS: [] }), true);
  }
  for (const host of ["aff.example.com", "100.100.10.20", "100.100.10.20:8788", dns + ".example.org"]) {
    assert.equal(requiresSecureCookie(new Headers({ host })), true);
  }
});

test("Cloudflare, HTTPS and foreign origins retain Secure", () => {
  for (const [key, value] of Object.entries({
    "cf-ray": "test",
    "cf-connecting-ip": "192.0.2.1",
    "x-forwarded-proto": "https",
    origin: "http://example.com",
  })) {
    assert.equal(requiresSecureCookie(new Headers({ host: ip, [key]: value })), true);
  }
});
