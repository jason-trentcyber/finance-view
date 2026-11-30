import { expect, test } from "@playwright/test";

// Checks 8 and 9 in the interface.

test("an unmatched description waits unnamed in the review queue", async ({ page }) => {
  await page.goto("/review");
  const items = page.getByTestId("transaction");
  await expect(items).toHaveCount(5);
  const stall = items.filter({ hasText: "SQ *MRKT STALL 7" });
  await expect(stall).toContainText("Unnamed");
  await expect(stall).toContainText("No category");
});

test("a correction with a rule names the transaction and leaves the queue; undo puts it back exactly", async ({ page }) => {
  await page.goto("/review");
  const stall = page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" });
  const amountBefore = await stall.locator(".tabular-nums").first().innerText();
  await stall.getByTestId("correct").click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("SQ *MRKT STALL 7");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Market stall");
  await dialog.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: "Groceries" }).click();
  await dialog.getByRole("checkbox", { name: /Make a rule/ }).click();
  await expect(dialog.getByLabel("Rule pattern")).toHaveValue("SQ MRKT STALL");
  await dialog.getByTestId("save-correction").click();
  await expect(dialog).toBeHidden();

  await expect(page.getByTestId("transaction")).toHaveCount(4);
  await page.goto("/transactions?q=stall");
  const named = page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" });
  await expect(named).toContainText("Market stall");
  await expect(named).toContainText("Groceries");
  await expect(named.locator(".tabular-nums").first()).toHaveText(amountBefore);

  const recent = page.getByTestId("recent-corrections");
  await expect(recent).toContainText("SQ *MRKT STALL 7 → Market stall");
  await recent.getByRole("button", { name: "Undo" }).first().click();
  await expect(recent).toContainText("undone");
  await expect(page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" })).toContainText("Unnamed");

  await page.goto("/review");
  await expect(page.getByTestId("transaction")).toHaveCount(5);
});
