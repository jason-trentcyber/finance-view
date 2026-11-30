import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // PGlite ships a WASM build of Postgres that must be loaded from node_modules at runtime.
  serverExternalPackages: ["@electric-sql/pglite"],
  poweredByHeader: false,
  // Agent instructions live in CLAUDE.md and AGENTS.md, written by the maintainer; the dev server must not add to them.
  agentRules: false,
};

export default nextConfig;
