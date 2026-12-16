import { expect, test } from "@playwright/test";
import { SCREENSHOT_DIR, sidewaysScroll } from "./helpers";

// Check 12: a phone layout that scrolls sideways.

const PAGES = [
  { path: "/", name: "dashboard", ready: "widget-net-worth" },
  { path: "/accounts", name: "accounts", ready: "accounts-list" },
  { path: "/cashflow", name: "cashflow", ready: "categories-detail" },
  { path: "/budget", name: "budget", ready: "budget-total" },
  { path: "/transactions", name: "transactions", ready: "transaction-list" },
  { path: "/review", name: "review-queue", ready: "transaction-list" },
];

test.describe("at a 390 px phone viewport", () => {
  test.use({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });

  for (const p of PAGES) {
    test(`${p.name} loads with no horizontal scroll`, async ({ page }) => {
      await page.goto(p.path);
      await expect(page.getByTestId(p.ready)).toBeVisible();
      expect(await sidewaysScroll(page)).toEqual([]);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/phone-${p.name}.png`, fullPage: true });
    });
  }

  test("the check itself catches a page that does scroll sideways", async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      const wide = document.createElement("div");
      wide.style.width = "600px";
      wide.style.height = "10px";
      document.querySelector("main")!.appendChild(wide);
    });
    expect(await sidewaysScroll(page)).not.toEqual([]);
  });
});

test.describe("at a desktop viewport", () => {
  test.use({ viewport: { width: 1280, height: 900 }, deviceScaleFactor: 2 });

  for (const p of [...PAGES, { path: "/recurring", name: "recurring", ready: "recurring-row" }, { path: "/investments", name: "investments", ready: "investment-summary" }]) {
    test(`${p.name} loads with no horizontal scroll`, async ({ page }) => {
      await page.goto(p.path);
      await expect(page.getByTestId(p.ready).first()).toBeVisible();
      expect(await sidewaysScroll(page)).toEqual([]);
      await page.screenshot({ path: `${SCREENSHOT_DIR}/desktop-${p.name}.png`, fullPage: true });
    });
  }
});
