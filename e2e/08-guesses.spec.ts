import { expect, test } from "@playwright/test";

// Issue #59: well-known merchants arrive named as a guess. Check 6 in the browser: a guess reads as a guess, by text.
// Runs the same against the private-instance build and the demo.

const SHACK = "TST* SHAKE SHACK 1123 BROOKLYN NY";

test("the transactions page narrows to guesses, each labelled as a guess, and none waits in the review queue", async ({ page }) => {
  await page.goto("/transactions?show=guesses");
  const rows = page.getByTestId("transaction");
  await expect(rows).toHaveCount(4);
  await expect(page.getByText("4 guessed transactions")).toBeVisible();
  for (const row of await rows.all()) await expect(row.getByTestId("guess-label")).toHaveText("guess");
  await expect(rows.filter({ hasText: SHACK })).toContainText("Shake Shack");
  await expect(rows.filter({ hasText: SHACK })).toContainText("Dining");

  await page.goto("/review");
  await expect(page.getByTestId("transaction")).toHaveCount(5);
  await expect(page.getByTestId("transaction").filter({ hasText: SHACK })).toHaveCount(0);
  await page.getByRole("link", { name: "see the guesses" }).click();
  await expect(page).toHaveURL(/show=guesses/);
});

test("check 6: in the list and in the edit dialog a guess, a rule-named row and a hand-named row read differently; undo returns the guess", async ({ page }) => {
  // A rule-named row: no label, and the dialog says a rule named it.
  await page.goto("/transactions?q=CORNER%20BEAN%20CAFE");
  const cafe = page.getByTestId("transaction").first();
  await expect(cafe.getByTestId("guess-label")).toHaveCount(0);
  await expect(cafe).not.toContainText("corrected");
  await cafe.getByTestId("correct").click();
  await expect(page.getByTestId("named-by")).toHaveText("Named by a rule.");
  await page.keyboard.press("Escape");

  // The guess: labelled in the list, and the dialog says it is a guess.
  await page.goto(`/transactions?q=${encodeURIComponent(SHACK)}`);
  const shack = page.getByTestId("transaction").filter({ hasText: SHACK });
  await expect(shack.getByTestId("guess-label")).toHaveText("guess");
  await shack.getByTestId("correct").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("named-by")).toContainText("A guess from the built-in list of well-known merchants");
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue("Shake Shack");

  // Edited like any other transaction: it becomes the person's own.
  await dialog.getByRole("textbox", { name: "Name" }).fill("Birthday dinner");
  await dialog.getByTestId("save-correction").click();
  await expect(dialog).toBeHidden();
  const edited = page.getByTestId("transaction").filter({ hasText: SHACK });
  await expect(edited).toContainText("Birthday dinner");
  await expect(edited).toContainText("corrected");
  await expect(edited.getByTestId("guess-label")).toHaveCount(0);
  await edited.getByTestId("correct").click();
  await expect(page.getByTestId("named-by")).toHaveText("Named by hand.");
  await page.keyboard.press("Escape");

  // Undoing the edit returns it to the guess.
  const recent = page.getByTestId("recent-corrections");
  await expect(recent).toContainText(`${SHACK} → Birthday dinner`);
  await recent.getByRole("button", { name: "Undo" }).first().click();
  await expect(recent).toContainText("undone");
  const back = page.getByTestId("transaction").filter({ hasText: SHACK });
  await expect(back).toContainText("Shake Shack");
  await expect(back.getByTestId("guess-label")).toHaveText("guess");
});
