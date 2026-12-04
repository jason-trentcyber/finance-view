import { expect, test, type Page } from "@playwright/test";
import { freeTwoSavingsTransfers, undoRecentCorrections } from "./helpers";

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

/** Holds every write back for a moment, so what a button reads while its request is pending can be seen. */
async function slowWrites(page: Page) {
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST") await new Promise((r) => setTimeout(r, 1_500));
    await route.continue();
  });
}

// Issue #5: a wrong transfer pairing can be corrected. Issue #29: the pair just rejected is not offered back.
test("a rule can be limited to the transaction's own amount; undo removes it", async ({ page }) => {
  await page.goto("/review");
  const stall = page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" });
  await stall.getByTestId("correct").click();

  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: "Name" }).fill("Market stall");
  await dialog.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: "Groceries" }).click();
  await expect(dialog.getByTestId("rule-same-amount")).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: /Make a rule/ }).click();
  // The amount offered is the bank's, shown and not typed.
  await expect(dialog.getByText("Only when the amount is exactly")).toContainText("18.00");
  await dialog.getByTestId("rule-same-amount").click();
  await dialog.getByTestId("save-correction").click();
  await expect(dialog).toBeHidden();

  await page.goto("/transactions?q=stall");
  const recent = page.getByTestId("recent-corrections");
  await expect(recent).toContainText('SQ *MRKT STALL 7 → Market stall (rule: contains "SQ MRKT STALL", amount -18.00)');
  await recent.getByRole("button", { name: "Undo" }).first().click();
  await page.goto("/review");
  await expect(page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" })).toHaveCount(1);
});

test("a card payment can be marked as not a transfer; the rejected partner is not offered again; undo puts the pair back", async ({ page }) => {
  await page.goto("/transactions?q=SUMMIT+CARD+SVCS+ONLINE+PMT");
  // The newest payment has not reached the card yet, so it has no pair; the one before it does.
  const payment = page.getByTestId("transaction").nth(1);
  const amount = await payment.locator(".tabular-nums").first().innerText();
  const dialog = page.getByRole("dialog");
  const recent = page.getByTestId("recent-corrections");

  await payment.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Card payment, paired with Card payment received (Travel card");
  // What "Not a transfer" does not do is said next to it.
  await expect(dialog.getByTestId("unlink-note")).toHaveText(
    "This separates these two only. A later import may pair this transaction with a different one of the same amount; naming it as income, spending or a loan payment prevents that.",
  );

  // While the unlink is pending nothing else can be pressed, and Save does not claim to be saving.
  const save = dialog.getByTestId("save-correction");
  await expect(save).toBeEnabled();
  await slowWrites(page);
  await dialog.getByTestId("unlink-transfer").click();
  await expect(dialog.getByTestId("unlink-transfer")).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(save).toHaveText("Save");
  await expect(dialog).toBeHidden();
  await page.unroute("**/*");
  await expect(recent).toContainText("Not a transfer: SUMMIT CARD SVCS ONLINE PMT and ONLINE PAYMENT RECEIVED");

  // No longer paired. Its only possible other side is the one just rejected, so nothing is offered.
  await payment.getByTestId("correct").click();
  await expect(save).toBeVisible();
  await expect(dialog.getByTestId("transfer-pair")).toHaveCount(0);
  await expect(dialog.getByTestId("transfer-candidates")).toHaveCount(0);
  await expect(payment.getByTestId("other-side-hint")).toHaveCount(0);

  // A save, on the other hand, does read "Saving…" while it is pending.
  await slowWrites(page);
  await save.click();
  await expect(save).toHaveText("Saving…");
  await expect(dialog).toBeHidden();
  await page.unroute("**/*");

  // Undo the save, then the unlink: the original pair is back, and the bank's amount never moved.
  await undoRecentCorrections(page);
  await payment.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Travel card");
  await expect(payment.locator(".tabular-nums").first()).toHaveText(amount);
});

// Issue #29: after "Not a transfer" a freed side is pointed at its likely real other side, and can be linked to it by hand.
test("a freed side is offered another transaction of the same amount, never the one rejected, and can be linked to it; undo puts both pairs back", async ({ page }) => {
  const dialog = page.getByRole("dialog");
  const recent = page.getByTestId("recent-corrections");
  const november = page.getByTestId("transaction").nth(0);
  const october = page.getByTestId("transaction").nth(1);
  await freeTwoSavingsTransfers(page);
  await expect(november).toContainText("Nov 16, 2026");
  await expect(october).toContainText("Oct 16, 2026");

  // Both rows say there is something to link, and nothing was paired for the person.
  await expect(november.getByTestId("other-side-hint")).toHaveText("possible other side to link");
  await expect(october.getByTestId("other-side-hint")).toBeVisible();
  await expect(november).not.toContainText("Own-account transfer");

  await november.getByTestId("correct").click();
  const candidates = dialog.getByTestId("transfer-candidates");
  await expect(candidates).toContainText("You said this was not a transfer with the transaction it was paired with. If its real other side is here, link them");
  // October's arrival in savings is offered; November's own, just rejected, is not.
  await expect(candidates.getByRole("listitem")).toHaveCount(1);
  await expect(candidates.getByRole("listitem")).toContainText("Oct 16, 2026");
  await candidates.getByTestId("link-transfer").click();
  await expect(dialog).toBeHidden();
  await expect(recent).toContainText("Linked as an own-account transfer: ONLINE TRANSFER TO SAV XXXX4821 and ONLINE TRANSFER FROM CHK XXXX1180");
  await expect(november).toContainText("Own-account transfer");
  await expect(november.getByTestId("other-side-hint")).toHaveCount(0);
  await november.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Oct 16, 2026");
  await page.keyboard.press("Escape");

  // Undo the link and both unlinks: November is paired with November's again.
  await undoRecentCorrections(page);
  await november.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Nov 16, 2026");
  await page.keyboard.press("Escape");
  await october.getByTestId("correct").click();
  await expect(dialog.getByTestId("transfer-pair")).toContainText("Oct 16, 2026");
});

test("a transaction can be given a category without a name; undo puts it back in the queue", async ({ page }) => {
  await page.goto("/review");
  const stall = () => page.getByTestId("transaction").filter({ hasText: "SQ *MRKT STALL 7" });
  await expect(stall().getByTestId("correct")).toHaveText("Edit");
  await stall().getByTestId("correct").click();

  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("save-correction")).toBeDisabled();
  await dialog.getByRole("combobox", { name: "Category" }).click();
  await page.getByRole("option", { name: "Groceries" }).click();
  // A rule still needs a name.
  await dialog.getByRole("checkbox", { name: /Make a rule/ }).click();
  await expect(dialog.getByTestId("save-correction")).toBeDisabled();
  await dialog.getByRole("checkbox", { name: /Make a rule/ }).click();
  await dialog.getByTestId("save-correction").click();
  await expect(dialog).toBeHidden();
  await expect(stall()).toHaveCount(0);

  await page.goto("/transactions?q=stall");
  await expect(stall()).toContainText("Groceries");
  await expect(stall()).not.toContainText("Unnamed");
  const recent = page.getByTestId("recent-corrections");
  await expect(recent).toContainText("SQ *MRKT STALL 7 → Groceries");
  await recent.getByRole("button", { name: "Undo" }).first().click();
  await page.goto("/review");
  await expect(stall()).toHaveCount(1);
});

