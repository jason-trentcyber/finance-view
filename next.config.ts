import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite ships a WASM build of Postgres that must be loaded from node_modules at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  poweredByHeader: false,
  // Agent instructions live in CLAUDE.md and AGENTS.md, written by the maintainer; the dev server must not add to them.
  agentRules: false,
  // The container image runs the minimal server Next.js writes to .next/standalone (Dockerfile).
  output: "standalone",
  // Migrations are read from disk at startup (src/db/client.ts).
  outputFileTracingIncludes: { "/**": ["./drizzle/**/*"] },
  experimental: {
    // Every action takes a few short fields. Nothing is uploaded (ADR-0005).
    serverActions: { bodySizeLimit: "16kb" },
  },
};

export default nextConfig;
