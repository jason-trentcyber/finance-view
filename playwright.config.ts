import { defineConfig, devices } from "@playwright/test";

const PORT = Number(process.env.E2E_PORT ?? 3100);
/** Set to test a server that is already running, such as the container image in CI. */
const EXTERNAL = process.env.E2E_BASE_URL;

export default defineConfig({
  testDir: "./e2e",
  // The tests share one server and one database, and some change configuration.
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [["list"]],
  use: {
    baseURL: EXTERNAL ?? `http://127.0.0.1:${PORT}`,
    trace: "off",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: EXTERNAL
    ? undefined
    : {
        // A fresh synthetic database for every run, then the production build.
        command: `npx tsx scripts/setup-db.ts --reset && npx next start -p ${PORT} -H 127.0.0.1`,
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: false,
        timeout: 120_000,
        // Always the throwaway PGlite database, never a DATABASE_URL from the shell.
        // E2E_DEMO=true runs the same build in demo mode (ADR-0005).
        // E2E_LOGIN=required switches the login on (ADR-0012); the demo ignores it, which is what that run shows.
        // The login's own browser checks (e2e/10-login.spec.ts) start a second server with it on.
        env: { PGLITE_DIR: ".pglite-e2e", DATABASE_URL: "", FV_DEMO: process.env.E2E_DEMO ?? "false", FINANCE_VIEW_LOGIN: process.env.E2E_LOGIN ?? "", FINANCE_VIEW_USERS_FILE: "" },
      },
});
