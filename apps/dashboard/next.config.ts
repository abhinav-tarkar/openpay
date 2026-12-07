import type { NextConfig } from "next";
import path from "node:path";

// The dashboard talks to the API through same-origin /api/* rewrites, so the session cookie
// stays first-party and httpOnly. API_INTERNAL_URL is read at build time.
const api = process.env.API_INTERNAL_URL ?? "http://localhost:3000";

const nextConfig: NextConfig = {
  output: "standalone",
  // Monorepo: trace files from the repo root so the standalone server includes hoisted deps.
  outputFileTracingRoot: path.join(__dirname, "../.."),
  poweredByHeader: false,
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${api}/:path*` }];
  },
};

export default nextConfig;
