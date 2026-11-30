import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { openTestDb, type DbHandle } from "./client";
import { accounts, balances, bankTransactions } from "./schema";

// Check 7: the bank's record altered.
// Original description, amount, date and balance cannot be changed through any
// application path; the database itself refuses.

let h: DbHandle;
let txId: number;

beforeAll(async () => {
  h = await openTestDb();
  await h.db.insert(accounts).values({
    id: "chk",
    name: "Checking",
    institution: "Bank",
    type: "checking",
    class: "asset",
    source: "synced",
    lastUpdatedAt: new Date("2026-01-01T00:00:00Z"),
  });
  const [row] = await h.db
    .insert(bankTransactions)
    .values({
      accountId: "chk",
      externalId: "x1",
      postedOn: "2026-01-02",
      amountCents: -1234,
      originalDescription: "FRESHMART #0412",
      originalBalanceCents: 100_000,
    })
    .returning();
  txId = row!.id;
  await h.db.insert(balances).values([
    { accountId: "chk", asOf: "2026-01-31", balanceCents: 98_766, source: "statement" },
    { accountId: "chk", asOf: "2026-02-28", balanceCents: 50_000, source: "manual" },
  ]);
});

afterAll(async () => h.close());

/** Drizzle wraps driver errors; the database's own message is on `cause`. */
async function expectRefused(attempt: Promise<unknown>) {
  const error = await attempt.then(
    () => null,
    (e: unknown) => e as Error & { cause?: Error },
  );
  expect(error, "the change was accepted").not.toBeNull();
  expect(`${error!.message} ${error!.cause?.message ?? ""}`).toMatch(/bank record is immutable/);
}

async function original() {
  const [row] = await h.db.select().from(bankTransactions).where(eq(bankTransactions.id, txId));
  return row!;
}

describe("check 7: the bank's record cannot be altered", () => {
  const attempts = {
    "original description": { originalDescription: "FreshMart" },
    amount: { amountCents: -1 },
    date: { postedOn: "2026-01-03" },
    "reported balance": { originalBalanceCents: 0 },
  } as const;

  for (const [field, change] of Object.entries(attempts)) {
    it(`rejects an update of the ${field}`, async () => {
      const before = await original();
      await expectRefused(h.db.update(bankTransactions).set(change).where(eq(bankTransactions.id, txId)));
      expect(await original()).toEqual(before);
    });
  }

  it("rejects raw SQL updates, deletes and truncation", async () => {
    const before = await original();
    await expectRefused(h.db.execute(sql`update bank_transactions set amount_cents = 0`));
    await expectRefused(h.db.execute(sql`delete from bank_transactions`));
    await expectRefused(h.db.execute(sql`truncate bank_transactions cascade`));
    expect(await original()).toEqual(before);
  });

  it("rejects changing a statement balance, but a manual balance stays editable", async () => {
    await expectRefused(h.db.update(balances).set({ balanceCents: 0 }).where(eq(balances.asOf, "2026-01-31")));
    await expectRefused(h.db.delete(balances).where(eq(balances.asOf, "2026-01-31")));
    await expectRefused(h.db.update(balances).set({ source: "statement" }).where(eq(balances.asOf, "2026-02-28")));
    await h.db.update(balances).set({ balanceCents: 51_000 }).where(eq(balances.asOf, "2026-02-28"));
    const rows = await h.db.select().from(balances).orderBy(balances.asOf);
    expect(rows.map((r) => r.balanceCents)).toEqual([98_766, 51_000]);
  });
});
