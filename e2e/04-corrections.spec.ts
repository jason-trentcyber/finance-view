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

// Issue #5: a wrong transfer pairing can be corrected, and a missed one made.
test("a card payment can be marked as not a transfer and linked again by hand; undoing both puts the pair back", async ({ page }) => {
  await page.goto("/transactions?q=SUMMIT+CARD+SVCS+ONLINE+PMT");
  // The newest payment has not reached the card yet, so it has no pair; the one before it does.
  const payment = page.getByTestId("transaction").nth(1);
  const amount = await payment.locator(".tabular-nums").first().innerText();
  const dialog = page.getByRole("dialog");
  const recent = page.getByTestId("recent-corrections");

  await payment.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Card payment, paired with Card payment received (Travel card");
  await dialog.getByTestId("unlink-transfer").click();
  await expect(dialog).toBeHidden();
  await expect(recent).toContainText("Not a transfer: SUMMIT CARD SVCS ONLINE PMT and ONLINE PAYMENT RECEIVED");

  // No longer paired, so the dialog offers the other side to link by hand.
  await payment.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toHaveCount(0);
  const candidate = dialog.getByTestId("transfer-candidates").getByRole("listitem").filter({ hasText: "Travel card" });
  await expect(candidate).toHaveCount(1);
  await candidate.getByTestId("link-transfer").click();
  await expect(dialog).toBeHidden();
  await expect(recent).toContainText("Linked as a card payment: SUMMIT CARD SVCS ONLINE PMT and ONLINE PAYMENT RECEIVED");

  // Undo the link, then the unlink: the original pair is back, and the bank's amount never moved.
  const linked = recent.getByRole("listitem").filter({ hasText: "Linked as a card payment" });
  const unlinked = recent.getByRole("listitem").filter({ hasText: "Not a transfer" });
  await linked.getByRole("button", { name: "Undo" }).click();
  await expect(linked).toContainText("undone");
  await payment.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-candidates")).toBeVisible();
  await page.keyboard.press("Escape");
  await unlinked.getByRole("button", { name: "Undo" }).click();
  await expect(unlinked).toContainText("undone");
  await payment.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Travel card");
  await expect(payment.locator(".tabular-nums").first()).toHaveText(amount);
});
