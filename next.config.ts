import type { NextConfig } from "next";

// Baseline response headers for the visitor interstitial only. The document is fully
// self-contained (one inline <style>, one inline <script>, no external asset), so
// default-src 'none' with 'unsafe-inline' for style/script is the tightest policy that
// still renders. connect-src 'self' allows the token-mode claim fetch (same origin only).
// Referrer-Policy stays strict-origin-when-cross-origin so the merchant
// still receives an origin referrer, matching the page's <meta name="referrer" content="origin">.
// Deliberately NOT global: /api/health and future admin routes need their own policy.
const INTERSTITIAL_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Content-Security-Policy",
    value:
      "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; connect-src 'self'",
  },
];

const nextConfig: NextConfig = {
  ...(process.env.AFF_STANDALONE === "1" ? { output: "standalone" as const } : {}),
  async headers() {
    return [
      {
        source: "/r/:slug*",
        headers: INTERSTITIAL_HEADERS,
      },
    ];
  },
};

export default nextConfig;
