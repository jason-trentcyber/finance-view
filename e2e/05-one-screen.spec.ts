import { expect, test, type Page } from "@playwright/test";
import { SCREENSHOT_DIR, sidewaysScroll, smallText, verticalOverflow, widgetOverflow } from "./helpers";

// Issue #10: the main dashboard fits on one screen.

const SIZES = [
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
];
const DEFAULT_ORDER = ["net-worth", "cashflow", "spending", "recurring", "investments", "accounts"];

/** Everything that answers the day-one questions, each of which has to be on screen without scrolling. */
function answers(page: Page) {
  const nw = page.getByTestId("widget-net-worth");
  const cf = page.getByTestId("widget-cashflow");
  return {
    "net worth": nw.getByTestId("net-worth-value"),
    "net worth trend": nw.locator(".recharts-surface"),
    income: cf.getByTestId("cashflow-income"),
    spending: cf.getByTestId("cashflow-spending"),
    "loan payments": cf.getByTestId("cashflow-loans"),
    "monthly trend": cf.locator(".recharts-surface"),
    "top spending categories": page.getByTestId("widget-spending").getByTestId("category-row"),
    "recurring charges next due or changed": page.getByTestId("widget-recurring").getByTestId("recurring-shortlist-item"),
    "a changed recurring charge": page.getByTestId("widget-recurring").getByTestId("price-change"),
    "stale accounts": page.getByTestId("widget-accounts").getByTestId("stale-badge"),
    "review queue count": page.getByTestId("review-count"),
  };
}

/** Check 2: every answer on the dashboard is fully in the viewport, with the page not scrolled. */
async function everyAnswerInViewport(page: Page) {
  await expect(page.getByTestId("review-count")).toHaveText("5 waiting for review");
  await expect(page.getByTestId("widget-accounts").getByTestId("stale-badge")).toHaveCount(3);
  await expect(page.getByTestId("widget-spending").getByTestId("category-row")).toHaveCount(5);
  for (const [name, locator] of Object.entries(answers(page))) {
    const all = await locator.all();
    expect(all.length, name).toBeGreaterThan(0);
    for (const el of all) await expect(el, name).toBeInViewport({ ratio: 1 });
  }
  expect(await page.evaluate(() => window.scrollY)).toBe(0);
}

async function dashboard(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("widget-net-worth").locator(".recharts-surface")).toBeVisible();
  await expect(page.getByTestId("widget-cashflow").locator(".recharts-bar-rectangle")).toHaveCount(14 * 3);
}

for (const size of SIZES) {
  test.describe(`at ${size.width} x ${size.height}`, () => {
    test.use({ viewport: size, deviceScaleFactor: 1 });

    test("check 1: the dashboard has no vertical and no horizontal scroll", async ({ page }) => {
      await dashboard(page);
      expect(await verticalOverflow(page)).toBe(0);
      expect(await sidewaysScroll(page)).toEqual([]);
      expect(await widgetOverflow(page)).toEqual([]);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/dashboard-${size.width}x${size.height}.png` });
    });

    test("check 1 catches a dashboard that does scroll", async ({ page }) => {
      await dashboard(page);
      await page.evaluate(() => {
        const li = document.createElement("li");
        li.style.height = "600px";
        document.querySelector('[data-testid="widget-recurring"] ul')!.appendChild(li);
      });
      expect(await verticalOverflow(page)).toBeGreaterThan(0);
    });

    test("check 1 catches a widget that overflows its cell before the page scrolls", async ({ page }) => {
      await dashboard(page);
      // 4 px more than the widget has spare: past its cell, but not yet past the page.
      await page.evaluate(() => {
        const cell = document.querySelector<HTMLElement>('[data-widget="recurring"]')!;
        const list = cell.querySelector("ul")!;
        const li = document.createElement("li");
        li.style.height = `${cell.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom + 4}px`;
        list.appendChild(li);
      });
      expect(await widgetOverflow(page)).toEqual([expect.stringMatching(/^recurring: [\d.]+px past its cell$/)]);
      expect(await verticalOverflow(page), "check 1's page scroll alone would not notice").toBe(0);
    });

    test("check 2: every answer is in the viewport without scrolling", async ({ page }) => {
      await dashboard(page);
      await everyAnswerInViewport(page);
    });

    test("check 3: no text under 14 px and every chart big enough to read its axis", async ({ page }) => {
      await dashboard(page);
      expect(await smallText(page, 14)).toEqual([]);
      for (const chart of await page.locator('[data-testid="widgets"] [data-slot="chart"]').all()) {
        const grid = await chart.locator(".recharts-cartesian-grid").boundingBox();
        expect(grid!.height, "plot height").toBeGreaterThanOrEqual(120);
        // Axis labels: at least three on each axis, and none overlapping its neighbour.
        for (const axis of ["xAxis", "yAxis"]) {
          const boxes = (await chart.locator(`.recharts-${axis}-tick-labels text`).evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON()))) as DOMRect[];
          expect(boxes.length, axis).toBeGreaterThanOrEqual(3);
          const sorted = [...boxes].sort((a, b) => (axis === "xAxis" ? a.left - b.left : a.top - b.top));
          for (let i = 1; i < sorted.length; i++) {
            if (axis === "xAxis") expect(sorted[i]!.left, "x labels overlap").toBeGreaterThanOrEqual(sorted[i - 1]!.right);
            else expect(sorted[i]!.top, "y labels overlap").toBeGreaterThanOrEqual(sorted[i - 1]!.bottom);
          }
        }
      }
    });
  });
}

// Issue #14: the fit has slack. With 8 px less height than each screen it still holds,
// so a font that renders a little taller on another machine cannot tip it into scrolling.
for (const size of SIZES) {
  const tighter = { width: size.width, height: size.height - 8 };
  test.describe(`with 8 px to spare at ${size.width} x ${size.height}`, () => {
    test.use({ viewport: tighter, deviceScaleFactor: 1 });

    test(`checks 1 and 2 still pass at ${tighter.width} x ${tighter.height}`, async ({ page }) => {
      await dashboard(page);
      expect(await verticalOverflow(page)).toBe(0);
      expect(await sidewaysScroll(page)).toEqual([]);
      expect(await widgetOverflow(page)).toEqual([]);
      await everyAnswerInViewport(page);
    });
  });
}

test.describe("detail and configuration", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("check 3 catches text under 14 px", async ({ page }) => {
    await dashboard(page);
    await page.getByTestId("review-count").evaluate((el) => ((el as HTMLElement).style.fontSize = "12px"));
    expect(await smallText(page, 14)).not.toEqual([]);
  });

  test("check 4: every widget links to its full detail, and nothing the dashboard showed before is lost", async ({ page }) => {
    const links: Record<string, string> = {
      "widget-net-worth": "/accounts",
      "widget-cashflow": "/cashflow",
      "widget-spending": "/cashflow#categories",
      "widget-recurring": "/recurring",
      "widget-investments": "/investments",
      "widget-accounts": "/accounts",
    };
    await dashboard(page);
    for (const [widget, href] of Object.entries(links)) await expect(page.getByTestId(widget).locator("a[data-detail-link]"), widget).toHaveAttribute("href", href);

    // Accounts: every account, with its institution, freshness, balance and as-of date.
    await page.getByTestId("widget-accounts").locator("a[data-detail-link]").click();
    await expect(page).toHaveURL(/\/accounts$/);
    const rows = page.getByTestId("accounts-list").locator('[data-testid^="account-"]');
    await expect(rows).toHaveCount(10);
    await expect(page.getByTestId("account-checking")).toContainText("Harbor Bank");
    await expect(page.getByTestId("account-checking")).toContainText("as of Nov 28, 2026");
    // Net worth: assets, debts, the carried-forward note and the month-by-month numbers.
    await expect(page.getByTestId("net-worth-detail")).toContainText("Assets");
    await expect(page.getByTestId("carried-forward")).toBeVisible();
    await expect(page.getByTestId("net-worth-detail").locator("details tbody tr")).toHaveCount(14);

    // Categories: every one, not only the top five.
    await page.goto("/");
    await page.getByTestId("widget-spending").locator("a[data-detail-link]").click();
    await expect(page).toHaveURL(/\/cashflow#categories$/);
    await expect(page.getByTestId("categories-detail").getByTestId("category-row")).toHaveCount(11);
    await expect(page.getByTestId("cashflow-detail")).toContainText("Transfers between your own accounts");
    await expect(page.getByTestId("cashflow-detail").locator("details tbody tr")).toHaveCount(14);

    // Recurring charges and holdings.
    await page.goto("/");
    await page.getByTestId("widget-recurring").locator("a[data-detail-link]").click();
    await expect(page.getByTestId("recurring-row").first()).toBeVisible();
    expect(await page.getByTestId("recurring-row").count()).toBeGreaterThan(5);
    await page.goto("/");
    await page.getByTestId("widget-investments").locator("a[data-detail-link]").click();
    await expect(page.getByRole("heading", { name: "Holdings" })).toBeVisible();
  });

  test("check 5: hiding and reordering still work, survive a reload, still fit, and hidden widgets give the rest their space", async ({ page }) => {
    const order = () => page.locator("[data-widget]").evaluateAll((els) => els.map((e) => e.getAttribute("data-widget")));
    const chartHeight = async () => (await page.getByTestId("widget-net-worth").locator('[data-slot="chart"]').boundingBox())!.height;
    await dashboard(page);
    expect(await order()).toEqual(DEFAULT_ORDER);
    const before = await chartHeight();

    await page.getByTestId("customize").click();
    const dialog = page.getByRole("dialog");
    for (const name of ["Spending by category", "Investments", "Accounts"]) await dialog.getByRole("switch", { name: `Show ${name}` }).click();
    await dialog.getByRole("button", { name: "Move Recurring charges up" }).click();
    await dialog.getByTestId("save-config").click();
    await expect(dialog).toBeHidden();
    const expected = ["net-worth", "cashflow", "recurring"];
    await expect.poll(order).toEqual(expected);

    await page.reload();
    await expect(page.getByTestId("widget-net-worth").locator(".recharts-surface")).toBeVisible();
    expect(await order()).toEqual(expected);
    expect(await verticalOverflow(page)).toBe(0);
    const after = await chartHeight();
    expect(after, `net worth chart ${before}px with six widgets, ${after}px with three`).toBeGreaterThan(before * 1.5);

    // Back to the default for the tests that follow.
    await page.getByTestId("customize").click();
    await page.getByRole("button", { name: "Reset" }).click();
    await page.getByTestId("save-config").click();
    await expect.poll(order).toEqual(DEFAULT_ORDER);
  });
});

test.describe("check 6: below 1440 x 900", () => {
  test("at 390 px the dashboard is one column with no sideways scroll", async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await page.goto("/");
    await expect(page.getByTestId("widget-net-worth")).toBeVisible();
    const boxes = await page.locator("[data-widget]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().toJSON() as DOMRect));
    expect(new Set(boxes.map((b) => Math.round(b.left))).size, "one column").toBe(1);
    for (let i = 1; i < boxes.length; i++) expect(boxes[i]!.top).toBeGreaterThan(boxes[i - 1]!.top);
    expect(await sidewaysScroll(page)).toEqual([]);
    await context.close();
  });
});
