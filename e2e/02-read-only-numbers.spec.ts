import { expect, test } from "@playwright/test";

// Check 11: stale data that looks current.
// The full list moved behind the dashboard's accounts widget (#10); the widget itself shows the stale ones.
test("every account shows when it last updated, and the stale ones are visibly marked", async ({ page }) => {
  await page.goto("/");
  const widget = page.getByTestId("widget-accounts");
  for (const id of ["card-travel", "retirement", "home"]) await expect(widget.getByTestId(`account-${id}`).getByTestId("stale-badge"), id).toBeVisible();
  await expect(widget.locator('[data-testid^="account-"]')).toHaveCount(3);
  await expect(widget.getByTestId("accounts-summary")).toHaveText("7 of 10 accounts up to date; 3 not updated within their limit.");

  await page.goto("/accounts");
  const accounts = page.getByTestId("accounts-list").locator('[data-testid^="account-"]');
  await expect(accounts).toHaveCount(10);
  for (const row of await accounts.all()) await expect(row.getByTestId("freshness")).toContainText(/Updated|updated/);

  for (const id of ["card-travel", "retirement", "home"]) {
    await expect(page.getByTestId(`account-${id}`).getByTestId("stale-badge"), id).toBeVisible();
  }
  for (const id of ["checking", "savings", "card-everyday", "brokerage", "mortgage"]) {
    await expect(page.getByTestId(`account-${id}`).getByTestId("stale-badge"), id).toHaveCount(0);
  }
  await expect(page.getByTestId("account-card-travel")).toContainText("Updated 18 days ago");
});

// Check 4 in the interface: a carried-forward balance says so, with its as-of date.
test("net worth names the balances carried forward and their as-of dates", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("carried-forward-count")).toHaveText("5 balances carried forward from an earlier date");
  await page.goto("/accounts");
  const note = page.getByTestId("carried-forward");
  await expect(note).toContainText("401(k) (as of Sep 30, 2026)");
  await expect(note).toContainText("Home (as of Apr 15, 2026, manual)");
});

// Check 5 in the interface: nothing on the investments view is labelled a return.
test("the investments view shows contributions and market change, and nothing is labelled a return", async ({ page }) => {
  await page.goto("/investments");
  const text = await page.locator("main").innerText();
  expect(text).not.toMatch(/\breturns?\b/i);
  expect(text).not.toMatch(/\bgains?\b/i);
  expect(text).toMatch(/Contributions/);
  expect(text).toMatch(/Market change/);
  // The flat-price month: a $500 contribution, zero market change.
  const march = page.getByTestId("investment-brokerage").locator('tr[data-period="2026-03"]');
  await expect(march).toContainText("+$500");
  await expect(march.getByTestId("market-change")).toHaveText("$0");
});

// Check 6 in the interface.
test("recurring charges show cadence, next date, the price change, and no next date for a stopped one; a decision survives a reload", async ({ page }) => {
  await page.goto("/recurring");
  const streamflix = page.getByTestId("recurring-row").filter({ hasText: "Streamflix" });
  await expect(streamflix).toContainText("monthly");
  await expect(streamflix.getByTestId("price-change")).toContainText("$12.99 → $15.49");
  await expect(streamflix.getByTestId("next-expected")).toContainText("Next expected Dec 14, 2026");
  const gym = page.getByTestId("recurring-row").filter({ hasText: "Ironworks Gym" });
  await expect(gym.getByTestId("next-expected")).toContainText("Stopped");
  await expect(gym.getByTestId("next-expected")).not.toContainText("Next expected");
  await expect(page.getByTestId("recurring-row").filter({ hasText: "CloudVault" })).toContainText("annual");

  await streamflix.getByRole("button", { name: "Confirm Streamflix" }).click();
  await expect(streamflix.getByRole("button", { name: "Clear decision for Streamflix" })).toContainText("Confirmed");
  await page.getByTestId("recurring-row").filter({ hasText: "Tunebox" }).getByRole("button", { name: "Dismiss Tunebox Music" }).click();
  await expect(page.getByRole("heading", { name: "Dismissed" })).toBeVisible();

  await page.reload();
  await expect(page.getByTestId("recurring-row").filter({ hasText: "Streamflix" })).toContainText("Confirmed");
  await expect(page.getByTestId("recurring-row").filter({ hasText: "Tunebox" })).toContainText("Dismissed");
  // Put them back for the tests that follow.
  await page.getByRole("button", { name: "Clear decision for Streamflix" }).click();
  await expect(page.getByRole("button", { name: "Confirm Streamflix" })).toBeVisible();
  await page.getByRole("button", { name: "Clear decision for Tunebox Music" }).click();
  await expect(page.getByRole("button", { name: "Confirm Tunebox Music" })).toBeVisible();
});

// Loan payments stay out of spending, but are drawn and totalled as money out.
test("cashflow shows money out as spending plus loan payments, with loan payments as their own series", async ({ page }) => {
  await page.goto("/");
  const widget = page.getByTestId("widget-cashflow");
  const dollars = (s: string) => Number(s.replace(/[^0-9.]/g, ""));
  const spending = dollars(await widget.getByTestId("cashflow-spending").locator("[data-stat-value]").innerText());
  const loans = dollars(await widget.getByTestId("cashflow-loans").locator("[data-stat-value]").innerText());
  expect(loans).toBeGreaterThan(0);
  expect(spending).toBeGreaterThan(0);
  expect(dollars(await widget.getByTestId("money-out").innerText())).toBe(spending + loans);
  for (const name of ["Income", "Spending", "Loan payments"]) await expect(widget.locator(".recharts-wrapper").locator("..").getByText(name, { exact: true })).toBeVisible();
  // Three series, two of them stacked: 14 months of bars each.
  await expect(widget.locator(".recharts-bar-rectangle")).toHaveCount(14 * 3);
});
