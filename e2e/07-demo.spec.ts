import { expect, test, type Browser, type Page } from "@playwright/test";

// Milestone 2, checks 1, 2, 4 and 5: the public demo's visitor isolation (ADR-0005).
// Runs against a server in demo mode: the container image in CI, or E2E_DEMO=true locally.

const PAGES = ["/", "/transactions", "/review", "/recurring", "/investments"];
const ALL_WIDGETS = ["net-worth", "cashflow", "spending", "recurring", "investments", "accounts"];

test.beforeEach(async ({ request }) => {
  const health = await (await request.get("/api/health")).json();
  test.skip(!health.demo, "the server is not in demo mode");
});

const widgets = (page: Page) => page.locator("[data-widget]").evaluateAll((els) => els.map((e) => e.getAttribute("data-widget")));

async function correct(page: Page, description: string, name: string) {
  await page.goto(`/transactions?q=${encodeURIComponent(description)}`);
  const row = page.getByTestId("transaction").filter({ hasText: description }).first();
  await row.getByTestId("correct").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: "Groceries" }).click();
  await dialog.getByRole("checkbox", { name: /Make a rule/ }).click();
  await dialog.getByTestId("save-correction").click();
  await expect(dialog).toBeHidden();
}

async function hideWidget(page: Page, title: string) {
  await page.goto("/");
  await page.getByTestId("customize").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("switch", { name: `Show ${title}` }).click();
  await dialog.getByTestId("save-config").click();
  await expect(dialog).toBeHidden();
}

async function dismiss(page: Page, seriesKey: string) {
  await page.goto("/recurring");
  const row = page.locator(`[data-testid="recurring-row"][data-series="${seriesKey}"]`);
  await row.getByRole("button", { name: /^Dismiss / }).click();
  await expect(row.getByRole("button", { name: /Clear decision/ })).toBeVisible();
}

async function nameOf(page: Page, description: string) {
  await page.goto(`/transactions?q=${encodeURIComponent(description)}`);
  return page.getByTestId("transaction").filter({ hasText: description }).first().innerText();
}

async function dismissedSeries(page: Page) {
  await page.goto("/recurring");
  return page.locator('[data-testid="recurring-row"]:has(button:text-matches("Dismissed"))').evaluateAll((els) => els.map((e) => e.getAttribute("data-series")));
}

async function visitor(browser: Browser) {
  const context = await browser.newContext();
  return { context, page: await context.newPage() };
}

test("check 1: two visitors each correct a transaction, make a rule, hide a widget and dismiss a charge, and neither sees the other's", async ({ browser }) => {
  const a = await visitor(browser);
  const b = await visitor(browser);
  await a.page.goto("/recurring");
  const series = await a.page.getByTestId("recurring-row").evaluateAll((els) => els.slice(0, 2).map((e) => e.getAttribute("data-series")!));
  expect(series).toHaveLength(2);

  await correct(a.page, "SQ *MRKT STALL 7", "Stall named by A");
  await hideWidget(a.page, "Monthly cashflow");
  await dismiss(a.page, series[0]!);

  await correct(b.page, "CORNER BEAN CAFE", "Cafe named by B");
  await hideWidget(b.page, "Spending by category");
  await dismiss(b.page, series[1]!);

  // A sees only A's changes.
  expect(await nameOf(a.page, "SQ *MRKT STALL 7")).toContain("Stall named by A");
  expect(await nameOf(a.page, "CORNER BEAN CAFE")).not.toContain("named by B");
  await a.page.goto("/");
  expect(await widgets(a.page)).toEqual(ALL_WIDGETS.filter((w) => w !== "cashflow"));
  expect(await dismissedSeries(a.page)).toEqual([series[0]]);
  await a.page.goto("/transactions");
  await expect(a.page.getByTestId("recent-corrections")).toContainText("Stall named by A");
  await expect(a.page.getByTestId("recent-corrections")).not.toContainText("Cafe named by B");

  // B sees only B's changes.
  expect(await nameOf(b.page, "CORNER BEAN CAFE")).toContain("Cafe named by B");
  expect(await nameOf(b.page, "SQ *MRKT STALL 7")).toContain("Unnamed");
  await b.page.goto("/");
  expect(await widgets(b.page)).toEqual(ALL_WIDGETS.filter((w) => w !== "spending"));
  expect(await dismissedSeries(b.page)).toEqual([series[1]]);
  await b.page.goto("/transactions");
  await expect(b.page.getByTestId("recent-corrections")).not.toContainText("Stall named by A");

  // A third visitor sees the household as everyone first sees it.
  const c = await visitor(browser);
  expect(await nameOf(c.page, "SQ *MRKT STALL 7")).toContain("Unnamed");
  expect(await nameOf(c.page, "CORNER BEAN CAFE")).not.toContain("named by B");
  await c.page.goto("/");
  expect(await widgets(c.page)).toEqual(ALL_WIDGETS);
  expect(await dismissedSeries(c.page)).toEqual([]);

  // The visitor id is an HttpOnly cookie that scripts on the page cannot read.
  const cookie = (await a.context.cookies()).find((k) => k.name === "fv_visitor");
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax" });
  expect(await a.page.evaluate(() => document.cookie)).not.toContain("fv_visitor");

  for (const v of [a, b, c]) await v.context.close();
});

test("check 2: Start over resets one visitor at once, leaves the other alone, and the bank record is the same for everyone", async ({ browser }) => {
  const a = await visitor(browser);
  const b = await visitor(browser);
  // The bank's description, date, account and amount, as shown under the readable name.
  const bankLine = async (page: Page) => {
    await page.goto("/transactions?q=SQ%20*MRKT%20STALL%207");
    const row = page.getByTestId("transaction").first();
    const description = await row.locator(".font-mono").innerText();
    const [date, , account] = await row.locator(".font-mono + div > span").allInnerTexts();
    const amount = await row.locator(".tabular-nums").first().innerText();
    return [description, date, account, amount].join(" | ");
  };
  const original = await bankLine(a.page);

  await correct(a.page, "SQ *MRKT STALL 7", "Stall named by A");
  await hideWidget(a.page, "Investments");
  await correct(b.page, "SQ *MRKT STALL 7", "Stall named by B");
  expect(await bankLine(a.page)).toBe(original);
  expect(await bankLine(b.page)).toBe(original);

  await a.page.goto("/review");
  await expect(a.page.getByTestId("transaction")).toHaveCount(4);
  await a.page.getByTestId("demo-notice").filter({ visible: true }).getByTestId("start-over").click();
  await expect(a.page.getByTestId("transaction")).toHaveCount(5);
  expect(await nameOf(a.page, "SQ *MRKT STALL 7")).toContain("Unnamed");
  await expect(a.page.getByTestId("recent-corrections")).toContainText("None yet.");
  await a.page.goto("/");
  expect(await widgets(a.page)).toEqual(ALL_WIDGETS);
  expect((await a.context.cookies()).find((k) => k.name === "fv_visitor")).toBeUndefined();

  // B's changes are untouched by A starting over.
  expect(await nameOf(b.page, "SQ *MRKT STALL 7")).toContain("Stall named by B");
  expect(await bankLine(b.page)).toBe(original);
  for (const v of [a, b]) await v.context.close();
});

test("checks 4 and 5: every page says the data is synthetic and the changes temporary, links to feedback, and offers no upload or long free text", async ({ page }) => {
  for (const path of PAGES) {
    await page.goto(path);
    // One notice is shown: a bar on a phone, a panel in the sidebar on a wider screen.
    const notice = page.getByTestId("demo-notice").filter({ visible: true });
    await expect(notice, path).toHaveCount(1);
    await expect(notice, path).toContainText("synthetic household");
    await expect(notice, path).toContainText("None of this is real data");
    await expect(notice, path).toContainText("Your changes are yours alone");
    await expect(notice, path).toContainText("deleted after 24 hours");
    await expect(notice.getByTestId("feedback-link"), path).toHaveAttribute("href", "https://github.com/jason-trentcyber/finance-view/issues/new");
    await expect(notice.getByTestId("start-over"), path).toBeVisible();
    await expect(page.locator('input[type="file"], textarea, form[enctype="multipart/form-data"]'), path).toHaveCount(0);
  }

  // Every free-text field, including the correction dialog's, is capped at the existing limits.
  await page.goto("/review");
  await page.getByTestId("transaction").first().getByTestId("correct").click();
  await page.getByRole("dialog").getByRole("checkbox", { name: /Make a rule/ }).click();
  const fields = await page.locator('input:not([type]), input[type="text"], input[type="search"]').evaluateAll((els) =>
    els.map((e) => ({ name: e.getAttribute("aria-label") ?? e.id, max: (e as HTMLInputElement).maxLength })),
  );
  expect(fields.length).toBeGreaterThanOrEqual(2);
  for (const f of fields) {
    expect(f.max, f.name).toBeGreaterThan(0);
    expect(f.max, f.name).toBeLessThanOrEqual(100);
  }
});

test.describe("at a 390 px phone viewport", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("check 5: the notice is a bar above the page, with feedback and Start over", async ({ page }) => {
    for (const path of PAGES) {
      await page.goto(path);
      const notice = page.getByTestId("demo-notice").filter({ visible: true });
      await expect(notice, path).toHaveCount(1);
      await expect(notice, path).toContainText("synthetic household");
      await expect(notice, path).toContainText("deleted after 24 hours");
      await expect(notice.getByTestId("feedback-link"), path).toBeVisible();
      await expect(notice.getByTestId("start-over"), path).toBeVisible();
      expect((await notice.boundingBox())!.y, path).toBe(0);
    }
  });
});
