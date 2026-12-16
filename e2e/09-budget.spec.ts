import { expect, test, type Page } from "@playwright/test";

// Issue #87: a monthly amount per category, and the month against it.

const row = (page: Page, categoryId: string) => page.locator(`[data-testid="budget-row"][data-category="${categoryId}"]`);
const cents = (text: string) => Math.round(Number(text.replace(/[^0-9.]/g, "")) * 100);

test("the synthetic household has budgets, and each shows spent and left that add up to the amount", async ({ page }) => {
  await page.goto("/budget");
  const groceries = row(page, "groceries");
  await expect(groceries.getByTestId("budget-input")).toHaveValue("800");
  const [, spent, budget] = /(\$[\d,.]+) of (\$[\d,.]+)/.exec(await groceries.getByTestId("budget-status").innerText())!;
  expect(cents(budget!)).toBe(800_00);
  const left = groceries.getByTestId("budget-left");
  const over = groceries.getByTestId("budget-over");
  if (await left.count()) expect(cents(await left.innerText())).toBe(800_00 - cents(spent!));
  else expect(cents(await over.innerText())).toBe(cents(spent!) - 800_00);
  // A category nobody gave an amount says so; it is not shown as a budget of zero.
  await expect(row(page, "travel").getByTestId("budget-status")).toContainText("No budget");
  await expect(row(page, "travel").getByTestId("budget-input")).toHaveValue("");
});

test("an amount is set, shown after a reload, refused when it is not an amount, and cleared", async ({ page }) => {
  await page.goto("/budget");
  const total = cents(await page.getByTestId("budget-total").locator("[data-stat-value]").innerText());
  const travel = row(page, "travel");
  const input = travel.getByTestId("budget-input");
  const save = travel.getByRole("button", { name: "Save" });

  await input.fill("12x");
  await expect(save).toBeDisabled();
  await input.fill("125.50");
  await save.click();
  await expect(travel.getByTestId("budget-status")).toContainText("of $125.50");
  await page.reload();
  await expect(row(page, "travel").getByTestId("budget-input")).toHaveValue("125.50");
  await expect(page.getByTestId("budget-total").locator("[data-stat-value]")).toHaveText(/\$/);
  expect(cents(await page.getByTestId("budget-total").locator("[data-stat-value]").innerText())).toBe(total + 125_50);

  await row(page, "travel").getByRole("button", { name: /^Clear the amount/ }).click();
  await expect(row(page, "travel").getByTestId("budget-status")).toContainText("No budget");
  await page.reload();
  expect(cents(await page.getByTestId("budget-total").locator("[data-stat-value]").innerText())).toBe(total);
});

test("the average is offered and only filled in: nothing is set until it is saved", async ({ page }) => {
  await page.goto("/budget");
  const shopping = row(page, "shopping");
  const offer = shopping.getByTestId("budget-suggestion");
  await expect(offer).toBeVisible();
  const amount = cents(await offer.innerText());
  await offer.click();
  await expect(shopping.getByTestId("budget-input")).toHaveValue(String(amount / 100));
  await page.reload();
  await expect(row(page, "shopping").getByTestId("budget-status")).toContainText("No budget");
});
