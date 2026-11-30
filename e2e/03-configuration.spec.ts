import { expect, test, type Page } from "@playwright/test";

// Check 10: configuration lost.

const order = (page: Page) => page.locator("[data-widget]").evaluateAll((els) => els.map((e) => e.getAttribute("data-widget")));

async function pick(page: Page, testId: string, option: string) {
  await page.getByTestId(testId).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("hidden and reordered widgets, a saved account filter and a date range survive a reload", async ({ page }) => {
  await page.goto("/");
  expect(await order(page)).toEqual(["net-worth", "cashflow", "spending", "recurring", "investments", "accounts"]);

  await page.getByTestId("customize").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("switch", { name: "Show Monthly cashflow" }).click();
  await dialog.getByRole("button", { name: "Move Recurring charges up" }).click();
  await dialog.getByRole("button", { name: "Move Recurring charges up" }).click();
  await dialog.getByRole("checkbox", { name: "Travel card" }).click();
  await dialog.getByRole("checkbox", { name: "401(k)" }).click();
  await pick(page, "range-from", "Mar 2026");
  await pick(page, "range-to", "Aug 2026");
  await dialog.getByTestId("save-config").click();
  await expect(dialog).toBeHidden();

  const expected = ["net-worth", "recurring", "spending", "investments", "accounts"];
  await expect.poll(() => order(page)).toEqual(expected);
  await expect(page.getByTestId("filter-summary")).toHaveText("Mar 2026 to Aug 2026 · 8 of 10 accounts");

  await page.reload();
  expect(await order(page)).toEqual(expected);
  await expect(page.getByTestId("widget-cashflow")).toHaveCount(0);
  await expect(page.getByTestId("filter-summary")).toHaveText("Mar 2026 to Aug 2026 · 8 of 10 accounts");
  await expect(page.getByTestId("account-card-travel")).toHaveCount(0);

  // The dialog opens on the saved state too.
  await page.getByTestId("customize").click();
  await expect(page.getByRole("switch", { name: "Show Monthly cashflow" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByRole("checkbox", { name: "Travel card" })).toHaveAttribute("aria-checked", "false");
  await expect(page.getByTestId("range-from")).toContainText("Mar 2026");

  // Reset, so later tests see the default dashboard.
  await page.getByRole("button", { name: "Reset" }).click();
  await page.getByTestId("save-config").click();
  await expect.poll(() => order(page)).toEqual(["net-worth", "cashflow", "spending", "recurring", "investments", "accounts"]);
});
