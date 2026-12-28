import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { runUserSet } from "../src/auth/cli";
import { readMembersFile, writeMembersFile, type Role } from "../src/auth/members";
import { SCREENSHOT_DIR, sidewaysScroll } from "./helpers";

// Issue #61, browser checks: an editor has every control, a viewer has none of them and sees the same figures on
// every page, a viewer's write is refused by the server whatever the page shows, and a member demoted while a page
// is open is refused on their next write. Like the login's own spec this starts its own server: the same build, a
// throwaway database, FINANCE_VIEW_LOGIN=required and a members file outside the repository with one synthetic
// editor and one synthetic viewer.

const PORT = Number(process.env.E2E_VIEWER_PORT ?? 3102);
const BASE = `http://127.0.0.1:${PORT}`;
// Synthetic passwords, written as plain words so nobody and no scanner takes them for a credential.
const ANA = { username: "ana", password: "a made up password for ana", role: "editor" };
const BEN = { username: "ben", password: "a made up password for ben", role: "viewer" };
const LOOKING_ONLY = "You are signed in to look only, so nothing was changed.";
const PAGES = ["/", "/accounts", "/cashflow", "/budget", "/transactions", "/review", "/recurring", "/investments"];

// A running container (E2E_BASE_URL) is the demo image: there is no build here to start, and the demo has no login.
test.skip(Boolean(process.env.E2E_BASE_URL), "needs the local build, not a running container");
test.describe.configure({ mode: "serial" });
test.use({ baseURL: BASE });

let server: ChildProcess | undefined;
let folder: string;
let membersFile: string;
/** What an editor saw on each page, once their changes were made: the figures a viewer has to see too. */
const editorSaw = new Map<string, string[]>();
/** A real "set a budget" request as the editor's browser sent it, to send again with a viewer's session. */
let budgetRequest: { url: string; headers: Record<string, string>; body: string } | undefined;

test.beforeAll(async () => {
  test.setTimeout(180_000);
  folder = mkdtempSync(path.join(tmpdir(), "fv-e2e-viewer-"));
  membersFile = path.join(folder, "members.json");
  for (const member of [ANA, BEN]) {
    await runUserSet([member.username, "--role", member.role], { env: { FINANCE_VIEW_USERS_FILE: membersFile }, cwd: process.cwd(), askHidden: async () => member.password, say: () => {} });
  }
  const env = { ...process.env, PGLITE_DIR: ".pglite-e2e-viewer", DATABASE_URL: "", FV_DEMO: "false", FINANCE_VIEW_LOGIN: "required", FINANCE_VIEW_USERS_FILE: membersFile };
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

async function signIn(page: Page, member: { username: string; password: string }, to = "/") {
  await page.goto(to);
  await page.getByLabel("Username").fill(member.username);
  await page.getByLabel("Password").fill(member.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  // On a phone the member's name is in the navigation, which is closed, so the page they land on is what is waited for.
  await expect(page).toHaveURL((url) => url.pathname !== "/sign-in");
  await expect(page.locator("main h1")).toBeVisible();
}

/** Changes a member's role in the members file and nothing else, as editing the file by hand does: their session goes on. */
function setRole(username: string, role: Role) {
  const file = readMembersFile(membersFile)!;
  writeMembersFile(membersFile, { ...file, members: file.members.map((m) => (m.username === username ? { ...m, role } : m)) });
}

/**
 * Every figure on the page, in order: amounts, percentages and counts, from the
 * page's text with its controls left out (a control's own label, such as "Use
 * average $420", is not a figure of the household).
 */
async function figures(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const main = document.querySelector("main")!.cloneNode(true) as HTMLElement;
    for (const control of Array.from(main.querySelectorAll("button, input, select, textarea, [role='dialog']"))) control.remove();
    return (main.textContent ?? "").match(/[-+−]?\$[\d,]+(?:\.\d+)?|[-+−]?\d+(?:\.\d+)?%|\b\d+ (?:transactions|charges|accounts|waiting)\b/g) ?? [];
  });
}

/** Every control on the page that is not for looking around: the name of each button, and each field. */
async function controls(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("button, [role='button'], input, select, textarea, [role='checkbox'], [role='switch'], [role='combobox']"))
      .filter((el) => el.checkVisibility())
      .map((el) => `${el.tagName.toLowerCase()}: ${el.getAttribute("aria-label") ?? el.getAttribute("name") ?? el.textContent?.trim() ?? ""}`),
  );
}

/** The controls of a page that change nothing: finding one's way, searching, the theme, signing out. */
const LOOKING = [
  /^button: (Light|Dark|System|Match the device|Use the .* theme)/i,
  /^button: Sign out$/,
  /^button: (Open navigation|Toggle Sidebar)$/,
  /^input: (q|Search)$/,
  /^select: (account|show|Account|Which transactions)$/,
  /^button: Search$/,
];

async function newMember(browser: Browser, member: typeof ANA, viewport = { width: 1280, height: 900 }): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: BASE, viewport, deviceScaleFactor: 2 });
  const page = await context.newPage();
  await signIn(page, member);
  return { context, page };
}

test("an editor has every control: customise, edit with its rule, undo, budget amounts and recurring decisions", async ({ browser }) => {
  const { context, page } = await newMember(browser, ANA);
  // Nothing says "looking only" to an editor.
  await expect(page.getByTestId("looking-only")).toHaveCount(0);

  await expect(page.getByTestId("customize")).toBeVisible();

  // Edit, with its rule, and afterwards an Undo for it.
  await page.goto("/transactions?q=MRKT+STALL");
  await page.getByTestId("transaction").first().getByTestId("correct").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /^Name/ }).fill("Market stall");
  await dialog.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: "Groceries" }).click();
  await expect(dialog.getByRole("checkbox", { name: /^Make a rule/ })).toBeVisible();
  await dialog.getByTestId("save-correction").click();
  await expect(dialog).toBeHidden();
  await page.goto("/transactions");
  await expect(page.getByTestId("recent-corrections").getByRole("button", { name: "Undo" })).toHaveCount(1);
  expect(await page.getByTestId("correct").count()).toBeGreaterThan(10);

  await page.goto("/review");
  expect(await page.getByTestId("correct").count()).toBeGreaterThan(0);

  // A recurring decision, so a viewer has one to be shown.
  await page.goto("/recurring");
  expect(await page.getByRole("button", { name: /^Confirm / }).count()).toBeGreaterThan(0);
  expect(await page.getByRole("button", { name: /^Dismiss / }).count()).toBeGreaterThan(0);
  await page.getByRole("button", { name: /^Confirm / }).first().click();
  await expect(page.getByRole("button", { name: /^Clear decision for / })).toHaveCount(1);

  // A budget amount, with the request the browser sent for it kept for later.
  await page.goto("/budget");
  const travel = page.locator('[data-testid="budget-row"][data-category="travel"]');
  await expect(page.getByTestId("budget-input").first()).toBeVisible();
  expect(await page.getByTestId("budget-suggestion").count()).toBeGreaterThan(0);
  await travel.getByTestId("budget-input").fill("150");
  const sent = page.waitForRequest((r) => r.method() === "POST" && Boolean(r.headers()["next-action"]));
  await travel.getByRole("button", { name: "Save" }).click();
  const request = await sent;
  await expect(travel.getByTestId("budget-status")).toContainText("of $150.00");
  const { "next-action": action, "content-type": contentType } = request.headers();
  budgetRequest = { url: request.url(), headers: { "next-action": action!, "content-type": contentType! }, body: request.postData()! };
  expect(budgetRequest.body).toContain("travel");

  // What every page shows now is what a viewer has to be shown.
  for (const url of PAGES) {
    await page.goto(url);
    await expect(page.locator("main h1")).toBeVisible();
    editorSaw.set(url, await figures(page));
    expect(editorSaw.get(url)!.length, `${url} has figures to compare`).toBeGreaterThan(0);
  }
  await context.close();
});

test("a viewer is told in words that they are looking only, opens every page an editor can, and sees the same figures", async ({ browser }) => {
  const { context, page } = await newMember(browser, BEN);
  await expect(page.getByTestId("looking-only")).toHaveText("Looking only. You cannot change anything.");
  for (const url of PAGES) {
    const response = await page.goto(url);
    expect(response!.status(), url).toBe(200);
    await expect(page.locator("main h1"), url).toBeVisible();
    // Said on every page, next to who they are.
    await expect(page.getByTestId("signed-in-as"), url).toHaveText("Signed in as ben");
    await expect(page.getByTestId("looking-only"), url).toBeVisible();
    expect(await figures(page), url).toEqual(editorSaw.get(url));
  }
  // The editor's work is there to be seen: the corrected name, the correction, the confirmed charge, the budget.
  await page.goto("/transactions?q=MRKT+STALL");
  await expect(page.getByTestId("transaction").first()).toContainText("Market stall");
  await expect(page.getByTestId("recent-corrections").locator("li")).toHaveCount(1);
  await page.goto("/recurring");
  await expect(page.getByTestId("recurring-decision")).toHaveText("Confirmed");
  await page.goto("/budget");
  await expect(page.locator('[data-testid="budget-row"][data-category="travel"]').getByTestId("budget-status")).toContainText("of $150.00");
  await context.close();
});

test("a viewer has no edit, customise, undo, rule, budget or recurring control on any page", async ({ browser }) => {
  const { context, page } = await newMember(browser, BEN);
  for (const url of [...PAGES, "/transactions?show=guesses", "/transactions?q=ONLINE+TRANSFER+TO+SAV"]) {
    await page.goto(url);
    await expect(page.locator("main h1"), url).toBeVisible();
    for (const id of ["customize", "correct", "save-correction", "save-config", "budget-input", "budget-suggestion", "rule-same-amount", "link-transfer", "unlink-transfer", "start-over"]) {
      await expect(page.getByTestId(id), `${id} on ${url}`).toHaveCount(0);
    }
    await expect(page.getByRole("button", { name: /Undo|Edit|Save|Clear|Confirm|Dismiss|Customi[sz]e|change|rule|Link|transfer/i }), url).toHaveCount(0);
    await expect(page.getByRole("dialog"), url).toHaveCount(0);
    // And nothing nobody thought to name: every control left is one for looking around.
    const left = (await controls(page)).filter((control) => !LOOKING.some((allowed) => allowed.test(control)));
    expect(left, url).toEqual([]);
  }
  await page.goto("/");
  await page.screenshot({ path: `${SCREENSHOT_DIR}/viewer-dashboard-1280.png` });
  await page.goto("/transactions");
  await page.screenshot({ path: `${SCREENSHOT_DIR}/viewer-transactions-1280.png` });
  await context.close();
});

/** Sends the editor's "set a budget" request again from this page, so with this member's cookie, for another amount in cents. Returns the server's answer. */
function send(page: Page, cents: string): Promise<string> {
  const { url, headers, body } = budgetRequest!;
  expect(body).toContain("15000");
  return page.evaluate(async (r) => (await fetch(r.url, { method: "POST", headers: r.headers, body: r.body })).text(), { url, headers, body: body.replace("15000", cents) });
}

test("a viewer who sends an editor's request anyway is refused by the server, and nothing changes", async ({ browser }) => {
  expect(budgetRequest).toBeDefined();
  const { context, page } = await newMember(browser, BEN);
  const status = page.locator('[data-testid="budget-row"][data-category="travel"]').getByTestId("budget-status");
  await page.goto("/budget");
  const before = await status.innerText();

  // The very request the editor's browser sent, with a different amount, and the viewer's cookie.
  const answer = await send(page, "99900");
  expect(answer).toContain(LOOKING_ONLY);
  expect(answer).not.toContain('"ok":true');
  await page.reload();
  expect(await status.innerText()).toBe(before);

  // The same request with the editor's cookie goes through, so it was a real write that the viewer was refused.
  const editor = await newMember(browser, ANA);
  expect(await send(editor.page, "16000")).toContain('"ok":true');
  await page.reload();
  await expect(status).toContainText("of $160.00");
  // Put back, so the figures the editor saw earlier are still the household's.
  expect(await send(editor.page, "15000")).toContain('"ok":true');
  await editor.context.close();
  await context.close();
});

test("an editor made a viewer while a page is open is refused on their next write, and the controls go", async ({ browser }) => {
  const { context, page } = await newMember(browser, ANA);
  await page.goto("/budget");
  const travel = page.locator('[data-testid="budget-row"][data-category="travel"]');
  await expect(travel.getByTestId("budget-status")).toContainText("of $150.00");
  try {
    setRole("ana", "viewer");
    // The page was rendered for an editor, so its controls are still there. The server is what refuses.
    await travel.getByTestId("budget-input").fill("777");
    await travel.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(LOOKING_ONLY)).toBeVisible();
    // Still signed in, not sent to the sign-in page; told they are looking only; and the controls are gone.
    await expect(page.getByTestId("looking-only")).toBeVisible();
    await expect(page.getByTestId("budget-input")).toHaveCount(0);
    await expect(travel.getByTestId("budget-status")).toContainText("of $150.00");
    await page.reload();
    await expect(travel.getByTestId("budget-status")).toContainText("of $150.00");
  } finally {
    setRole("ana", "editor");
  }
  // An editor again at their next request, with the same session.
  await page.reload();
  await expect(page.getByTestId("looking-only")).toHaveCount(0);
  await expect(travel.getByTestId("budget-input")).toHaveValue("150");
  await context.close();
});

test("a viewer can sign out", async ({ browser }) => {
  const { context, page } = await newMember(browser, BEN);
  await page.getByTestId("sign-out").click();
  await expect(page).toHaveURL((url) => url.pathname === "/sign-in");
  expect(await context.cookies()).toEqual([]);
  await context.close();
});

test("a viewer at 390 px: the same pages, nothing sideways, no accessibility violation, and the words in the navigation", async ({ browser }) => {
  const { context, page } = await newMember(browser, BEN, { width: 390, height: 844 });
  for (const url of PAGES) {
    await page.goto(url);
    await expect(page.locator("main h1"), url).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await sidewaysScroll(page), url).toEqual([]);
    expect(await figures(page), url).toEqual(editorSaw.get(url));
    await expect(page.getByTestId("correct"), url).toHaveCount(0);
    await expect(page.getByTestId("customize"), url).toHaveCount(0);
    if (url === "/" || url === "/transactions") {
      // The charts are left out: a chart's label sits on a plain div, which axe reports for an editor and with login off as well. It is not this issue's.
      const axe = await new AxeBuilder({ page }).exclude('[data-slot="chart"]').analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.html.slice(0, 120)).join(" | ")}`), url).toEqual([]);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/viewer-${url === "/" ? "dashboard" : "transactions"}-390.png` });
    }
  }
  // On a phone the member is shown in the navigation, which opens over the page.
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(page.getByTestId("signed-in-as")).toHaveText("Signed in as ben");
  await expect(page.getByTestId("looking-only")).toBeVisible();
  // The navigation slides in; wait until it has stopped.
  await expect.poll(async () => (await page.getByTestId("looking-only").boundingBox())?.x ?? -1).toBeGreaterThanOrEqual(0);
  await page.waitForTimeout(300);
  // The words are no smaller than the rest of the navigation, and fit beside Sign out.
  expect(Number.parseFloat(await page.getByTestId("looking-only").evaluate((el) => getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(14);
  expect(await sidewaysScroll(page)).toEqual([]);
  await page.screenshot({ path: `${SCREENSHOT_DIR}/viewer-navigation-390.png` });
  await context.close();
});
