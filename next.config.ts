import type { NextConfig } from "next";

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
