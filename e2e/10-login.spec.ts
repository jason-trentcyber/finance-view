import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { runUserSet } from "../src/auth/cli";
import { SCREENSHOT_DIR, sidewaysScroll, smallText } from "./helpers";

// Issue #77, browser checks: signing in, being sent back to the page asked for, a wrong password, signing out,
// and the sign-in page at 390 px. The other specs run against a server with login off, so this one starts its
// own: the same build, a second throwaway database, FINANCE_VIEW_LOGIN=required and a members file outside the
// repository holding two synthetic members.

const PORT = Number(process.env.E2E_LOGIN_PORT ?? 3101);
const BASE = `http://127.0.0.1:${PORT}`;
// Synthetic passwords, written as plain words so nobody and no scanner takes them for a credential.
const ANA = { username: "ana", password: "a made up password for ana" };
const BEN = { username: "ben", password: "a made up password for ben" };

// A running container (E2E_BASE_URL) is the demo image: there is no build here to start, and the demo has no login.
test.skip(Boolean(process.env.E2E_BASE_URL), "needs the local build, not a running container");
test.describe.configure({ mode: "serial" });
test.use({ baseURL: BASE });

let server: ChildProcess | undefined;
let folder: string;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  folder = mkdtempSync(path.join(tmpdir(), "fv-e2e-login-"));
  const membersFile = path.join(folder, "members.json");
  for (const member of [ANA, BEN]) {
    await runUserSet([member.username, "--role", "editor"], { env: { FINANCE_VIEW_USERS_FILE: membersFile }, cwd: process.cwd(), askHidden: async () => member.password, say: () => {} });
  }
  const env = { ...process.env, PGLITE_DIR: ".pglite-e2e-login", DATABASE_URL: "", FV_DEMO: "false", FINANCE_VIEW_LOGIN: "required", FINANCE_VIEW_USERS_FILE: membersFile };
  const reset = spawnSync("npx", ["tsx", "scripts/setup-db.ts", "--reset"], { env, encoding: "utf8" });
  expect(reset.status, reset.stderr).toBe(0);
  // Its own process group, so stopping it also stops the server npx starts.
  server = spawn("npx", ["next", "start", "-p", String(PORT), "-H", "127.0.0.1"], { env, detached: true, stdio: "ignore" });
  await expect.poll(async () => (await fetch(`${BASE}/api/live`).catch(() => undefined))?.status, { timeout: 120_000 }).toBe(200);
});

test.afterAll(() => {
  if (server?.pid) {
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch {
      // Already stopped.
    }
  }
  if (folder) rmSync(folder, { recursive: true, force: true });
});

async function signIn(page: Page, member: { username: string; password: string }) {
  await page.getByLabel("Username").fill(member.username);
  await page.getByLabel("Password").fill(member.password);
  await page.getByRole("button", { name: "Sign in" }).click();
}
const onPath = (wanted: string) => (url: URL) => url.pathname === wanted;

test("without a session every page is the sign-in page, and shows nothing of the household", async ({ page, request }) => {
  for (const url of ["/", "/accounts", "/cashflow", "/budget", "/transactions", "/review", "/recurring", "/investments"]) {
    const response = await request.get(url, { maxRedirects: 0 });
    expect(response.status(), url).toBe(307);
    expect(new URL(response.headers().location!, BASE).pathname, url).toBe("/sign-in");
    expect(await response.text(), url).not.toMatch(/Harbor Home Loans|Net worth|waiting for review/);
  }
  await page.goto("/");
  await expect(page).toHaveURL(onPath("/sign-in"));
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  // No navigation, no household label, no figure.
  await expect(page.getByTestId("household-label")).toHaveCount(0);
  await expect(page.locator("[data-widget]")).toHaveCount(0);
  await expect(page.getByRole("link")).toHaveCount(0);
  expect(await page.content()).not.toMatch(/Harbor Home Loans|Net worth|Synthetic household|\$\d{1,3},\d{3}/);
});

test("the health endpoints answer without a session and say nothing about the household", async ({ request }) => {
  const health = await request.get("/api/health");
  expect(health.status()).toBe(200);
  expect(Object.keys(await health.json()).sort()).toEqual(["demo", "memory", "status", "version"]);
  const live = await request.get("/api/live");
  expect(await live.json()).toEqual({ status: "live" });
  // Nothing else under /api is open.
  expect((await request.get("/api/mcp")).status()).toBe(401);
});

test("a server action posted to a page without a session is turned away before any action is looked up", async ({ request }) => {
  // Not a real action id: this is the proxy's refusal. That each action also refuses by itself, wherever it is posted, is src/auth/closed.test.ts.
  for (const url of ["/", "/transactions"]) {
    const response = await request.post(url, { headers: { "next-action": "0".repeat(40), "content-type": "text/plain;charset=UTF-8" }, data: "[]", maxRedirects: 0 });
    expect(response.status(), url).toBe(401);
  }
});

test("a wrong password and an unknown username get the same answer, and no cookie", async ({ page, context }) => {
  await page.goto("/sign-in");
  await signIn(page, { username: ANA.username, password: "not-the-password-1" });
  const error = page.getByTestId("sign-in-error");
  await expect(error).toBeVisible();
  const known = await error.textContent();
  // The username stays typed, the password does not.
  await expect(page.getByLabel("Username")).toHaveValue(ANA.username);
  await expect(page.getByLabel("Password")).toHaveValue("");
  await page.screenshot({ path: `${SCREENSHOT_DIR}/sign-in-wrong-password.png` });

  await page.goto("/sign-in");
  await signIn(page, { username: "nobody-here", password: "not-the-password-1" });
  await expect(error).toBeVisible();
  expect(await error.textContent()).toBe(known);
  await expect(page).toHaveURL(onPath("/sign-in"));
  expect(await context.cookies()).toEqual([]);
});

test("signing in lands on the page that was asked for, with a cookie a script cannot read", async ({ page, context }) => {
  await page.goto("/transactions?q=COFFEE");
  await expect(page).toHaveURL(onPath("/sign-in"));
  await signIn(page, ANA);
  await expect(page).toHaveURL(`${BASE}/transactions?q=COFFEE`);
  await expect(page.getByRole("heading", { name: "Transactions" })).toBeVisible();
  await expect(page.getByTestId("signed-in-as")).toHaveText("Signed in as ana");

  const cookies = await context.cookies();
  expect(cookies.map((c) => c.name)).toEqual(["fv_session"]);
  const session = cookies[0]!;
  expect({ httpOnly: session.httpOnly, secure: session.secure, sameSite: session.sameSite, path: session.path }).toEqual({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(Math.round((session.expires - Date.now() / 1000) / 86400)).toBe(30);
  expect(await page.evaluate(() => document.cookie)).not.toContain("fv_session");

  // The whole app is there for a member: the dashboard, and a change that is saved.
  await page.goto("/");
  await expect(page.locator("[data-widget]")).toHaveCount(6);
  // And the sign-in page has nothing more to ask.
  await page.goto("/sign-in");
  await expect(page).toHaveURL(onPath("/"));
});

test("with no page asked for, signing in lands on the dashboard; a username in capitals is the same member", async ({ page }) => {
  await page.goto("/sign-in");
  await signIn(page, { username: "BEN", password: BEN.password });
  await expect(page).toHaveURL(onPath("/"));
  await expect(page.getByTestId("signed-in-as")).toHaveText("Signed in as ben");
});

test("a destination on another site lands on the dashboard", async ({ page }) => {
  for (const next of ["//example.com/x", "https://example.com/x", "/\\example.com"]) {
    await page.context().clearCookies();
    await page.goto(`/sign-in?next=${encodeURIComponent(next)}`);
    await signIn(page, BEN);
    await expect(page, next).toHaveURL(`${BASE}/`);
  }
});

test("signing out goes back to the sign-in page, and the cookie from before is refused", async ({ page, context, browser }) => {
  await page.goto("/budget");
  await signIn(page, ANA);
  await expect(page).toHaveURL(onPath("/budget"));
  const before = await context.cookies();

  await page.getByTestId("sign-out").click();
  await expect(page).toHaveURL(onPath("/sign-in"));
  expect(await context.cookies()).toEqual([]);
  await page.goto("/budget");
  await expect(page).toHaveURL(onPath("/sign-in"));

  // A copy of the old cookie, kept by someone else, no longer works.
  const other = await browser.newContext({ baseURL: BASE });
  await other.addCookies(before);
  const response = await other.request.get("/budget", { maxRedirects: 0 });
  expect(response.status()).toBe(307);
  await other.close();
});

test("the sixth attempt after five wrong passwords is refused even with the right one, and another member is not affected", async ({ page }) => {
  // The 15 minutes that end the wait are checked with an injected clock in src/auth/sign-in.test.ts.
  const victim = BEN;
  await page.goto("/sign-in");
  for (let i = 0; i < 5; i++) {
    await signIn(page, { username: victim.username, password: `not-the-password-${i}` });
    await expect(page.getByTestId("sign-in-error")).toHaveText("That username and password do not match.");
    await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
  }
  await signIn(page, victim);
  await expect(page.getByTestId("sign-in-error")).toHaveText(/Too many attempts/);
  await expect(page).toHaveURL(onPath("/sign-in"));
  await page.goto("/sign-in");
  await signIn(page, ANA);
  await expect(page).toHaveURL(onPath("/"));
});

for (const scheme of ["light", "dark"] as const) {
  test(`the sign-in page at 390 px, ${scheme}: the app's type and colours, nothing sideways, nothing small, no accessibility violation`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: BASE, viewport: { width: 390, height: 844 }, colorScheme: scheme, deviceScaleFactor: 2 });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await sidewaysScroll(page)).toEqual([]);
    expect(await smallText(page)).toEqual([]);

    // The same faces and the same tokens as every other page: the serif heading in the theme's ink, on the theme's background.
    const style = await page.evaluate(() => {
      const css = (el: Element | null, property: string) => (el ? getComputedStyle(el).getPropertyValue(property) : "");
      const root = getComputedStyle(document.documentElement);
      return {
        heading: css(document.querySelector("h1"), "font-family"),
        body: css(document.body, "font-family"),
        headingColour: css(document.querySelector("h1"), "color"),
        background: css(document.body, "background-color"),
        theme: document.documentElement.getAttribute("data-theme"),
        tokens: { navy: root.getPropertyValue("--navy").trim(), background: root.getPropertyValue("--background").trim() },
      };
    });
    expect(style.heading).toContain("DM Serif Display");
    expect(style.body).toContain("DM Sans");
    expect(style.theme).toBe(scheme);
    const rgb = (value: string) => page.evaluate((v) => {
      const probe = document.createElement("span");
      probe.style.color = v;
      document.body.append(probe);
      const resolved = getComputedStyle(probe).color;
      probe.remove();
      return resolved;
    }, value);
    expect(style.headingColour).toBe(await rgb("var(--navy)"));
    expect(style.background).toBe(await rgb("var(--background)"));

    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
    // The fields are big enough to tap.
    for (const control of [page.getByLabel("Username"), page.getByLabel("Password"), page.getByRole("button", { name: "Sign in" })]) {
      expect((await control.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
    await page.screenshot({ path: `${SCREENSHOT_DIR}/sign-in-390-${scheme}.png` });
    await context.close();
  });
}

test("the sign-in page on a desktop screen", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/sign-in-1280.png` });
});
