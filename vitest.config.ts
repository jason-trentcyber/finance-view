import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "evals/**/*.test.ts", "deploy/**/*.test.ts", ".github/scripts/**/*.test.ts", ".claude/hooks/**/*.test.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
