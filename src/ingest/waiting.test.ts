import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asc, eq } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { annotations, bankTransactions, householdMeta, rules } from "@/db/schema";
import { computeCashflow } from "@/domain/cashflow";
import { isWaitingForReview } from "@/domain/naming-status";
import { FakeNamingProvider, MerchantListProvider } from "@/naming/provider";
import { correctTransaction, undoCorrection } from "@/server/corrections";
import { loadLedger } from "@/server/ledger";
import type { SyntheticHousehold } from "@/synthetic/household";
import { seedSynthetic } from "@/synthetic/seed";
import { ingest, MERCHANT_PASS_KEY, nameWaiting, nameWaitingOnce } from "./ingest";

// Issue #59: the built-in merchant list, at ingestion and in the one-time pass over transactions already waiting.

const list = new MerchantListProvider();
const fetchSpy = vi.fn(() => {
  throw new Error("no network call is allowed during naming");
});

/** An instance as it was before the merchant list: everything no rule named is waiting for review. */
async function instanceBeforeTheList() {
  const h = await openTestDb();
  const { household } = await seedSynthetic(h.db, { provider: new FakeNamingProvider() });
  return { h, household };
}

async function byDescription(db: DbHandle["db"], description: string) {
  return db
    .select({ id: bankTransactions.id, name: annotations.readableName, category: annotations.categoryId, status: annotations.status, ruleId: annotations.ruleId })
    .from(bankTransactions)
    .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
    .where(eq(bankTransactions.originalDescription, description));
}

const allAnnotations = (db: DbHandle["db"]) => db.select().from(annotations).orderBy(asc(annotations.transactionId));

beforeAll(() => vi.stubGlobal("fetch", fetchSpy));
afterAll(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
});

describe("at ingestion", () => {
  let h: DbHandle;
  let household: SyntheticHousehold;
  beforeAll(async () => {
    h = await openTestDb();
    household = (await seedSynthetic(h.db, { provider: list })).household;
  });
  afterAll(async () => h.close());

  it("a description that plainly names a well-known merchant arrives named, categorised and marked as a guess", async () => {
    expect(household.facts.guessed.length).toBeGreaterThan(0);
    for (const g of household.facts.guessed) {
      expect(await byDescription(h.db, g.description), g.description).toEqual([expect.objectContaining({ name: g.readableName, category: g.categoryId, status: "provider", ruleId: null })]);
    }
    for (const d of household.facts.unmatchedDescriptions) expect((await byDescription(h.db, d))[0], d).toMatchObject({ name: null, status: "needs_review" });
  });

  it("check 3: with a person's rule and a list entry both matching, the rule's name and category are stored", async () => {
    await h.db.insert(rules).values([
      { pattern: "STARBUCKS", match: "contains", readableName: "Office coffee run", categoryId: "entertainment", origin: "user" },
      { pattern: "SHELL OIL 9", match: "contains", readableName: "Neighbourhood fuel", categoryId: "transport", origin: "seed" },
    ]);
    const tx = (externalId: string, description: string) => ({ accountId: "checking", externalId, postedOn: "2026-11-28" as const, amountCents: -1_250, description, balanceCents: null });
    await ingest(h.db, { transactions: [tx("rule-1", "STARBUCKS STORE 08812 SEATTLE WA"), tx("rule-2", "SHELL OIL 9912 HOUSTON TX"), tx("rule-3", "STARBUCKS")] }, list);
    expect((await byDescription(h.db, "STARBUCKS STORE 08812 SEATTLE WA"))[0]).toMatchObject({ name: "Office coffee run", category: "entertainment", status: "rule" });
    expect((await byDescription(h.db, "SHELL OIL 9912 HOUSTON TX"))[0]).toMatchObject({ name: "Neighbourhood fuel", category: "transport", status: "rule" });
  });
});

describe("the one-time pass over transactions already waiting", () => {
  let h: DbHandle;
  let household: SyntheticHousehold;
  beforeAll(async () => ({ h, household } = await instanceBeforeTheList()));
  afterAll(async () => h.close());

  it("check 3: leaves a transaction named by hand untouched, by name or by category alone", async () => {
    const [shack] = await byDescription(h.db, household.facts.guessed[0]!.description);
    const [shell] = await byDescription(h.db, household.facts.guessed[1]!.description);
    expect(shack).toMatchObject({ status: "needs_review" });
    await correctTransaction(h.db, { transactionId: shack!.id, readableName: "Birthday dinner", categoryId: "entertainment" });
    await correctTransaction(h.db, { transactionId: shell!.id, readableName: "", categoryId: "travel" });
    const handNamed = (await allAnnotations(h.db)).filter((a) => a.status === "manual");

    const named = await nameWaitingOnce(h.db, list);
    expect(named).toBe(household.facts.guessed.length - 2);
    const after = await allAnnotations(h.db);
    for (const before of handNamed) expect(after.find((a) => a.transactionId === before.transactionId)).toEqual(before);
    expect((await byDescription(h.db, household.facts.guessed[0]!.description))[0]).toMatchObject({ name: "Birthday dinner", category: "entertainment", status: "manual" });
    expect((await byDescription(h.db, household.facts.guessed[1]!.description))[0]).toMatchObject({ name: null, category: "travel", status: "manual" });
  });

  it("check 4: a waiting transaction that matches the list is guessed; one that does not still waits", async () => {
    for (const g of household.facts.guessed.slice(2)) {
      expect((await byDescription(h.db, g.description))[0], g.description).toMatchObject({ name: g.readableName, category: g.categoryId, status: "provider" });
    }
    for (const d of household.facts.unmatchedDescriptions) {
      expect((await byDescription(h.db, d))[0], d).toMatchObject({ name: null, category: null, status: "needs_review" });
    }
  });

  it("check 5: run again, it changes no row; and it runs once per version of the list", async () => {
    const before = await allAnnotations(h.db);
    expect(await nameWaiting(h.db, list)).toBe(0);
    expect(await nameWaitingOnce(h.db, list)).toBeNull();
    expect(await allAnnotations(h.db)).toEqual(before);
    expect((await h.db.select().from(householdMeta).where(eq(householdMeta.key, MERCHANT_PASS_KEY)))[0]?.value).toBe("1");
    // A new version of the list runs it again, and that still changes nothing that was not waiting.
    expect(await nameWaitingOnce(h.db, list, "test-next")).toBe(0);
    expect(await allAnnotations(h.db)).toEqual(before);
  });

  it("check 5: does not re-guess a transaction a person has since edited", async () => {
    const target = household.facts.guessed[2]!;
    const [guessed] = await byDescription(h.db, target.description);
    expect(guessed).toMatchObject({ status: "provider" });
    await correctTransaction(h.db, { transactionId: guessed!.id, readableName: "Gift for Sam", categoryId: "shopping" });
    expect(await nameWaiting(h.db, list)).toBe(0);
    expect((await byDescription(h.db, target.description))[0]).toMatchObject({ name: "Gift for Sam", status: "manual" });
  });

  it("names a waiting transaction by a rule before the list, and never writes a row that stopped waiting", async () => {
    const tx = (externalId: string, description: string) => ({ accountId: "checking", externalId, postedOn: "2026-11-28" as const, amountCents: -900, description, balanceCents: null });
    await ingest(h.db, { transactions: [tx("wait-1", "DUNKIN #345612 BOSTON MA"), tx("wait-2", "PANERA BREAD #601")] }, new FakeNamingProvider());
    await h.db.insert(rules).values({ pattern: "DUNKIN", match: "contains", readableName: "Morning coffee", categoryId: "dining", origin: "user" });
    // A provider that answers as if a person had named the second one while the pass was running.
    const racing = {
      id: "racing",
      async suggest(inputs: readonly { description: string }[]) {
        const [panera] = await byDescription(h.db, "PANERA BREAD #601");
        await correctTransaction(h.db, { transactionId: panera!.id, readableName: "Lunch with Ana", categoryId: "dining" });
        return list.suggest(inputs);
      },
    };
    expect(await nameWaiting(h.db, racing)).toBe(1);
    expect((await byDescription(h.db, "DUNKIN #345612 BOSTON MA"))[0]).toMatchObject({ name: "Morning coffee", status: "rule" });
    expect((await byDescription(h.db, "PANERA BREAD #601"))[0]).toMatchObject({ name: "Lunch with Ana", status: "manual" });
  });
});

describe("a guess in use", () => {
  let h: DbHandle;
  let household: SyntheticHousehold;
  beforeAll(async () => {
    h = await openTestDb();
    household = (await seedSynthetic(h.db, { provider: list })).household;
  });
  afterAll(async () => h.close());

  it("leaves the review queue and counts in cashflow under its guessed category", async () => {
    const shack = household.facts.guessed[0]!;
    const before = await instanceBeforeTheList();
    try {
      const [withList, without] = [await loadLedger(h.db), await loadLedger(before.h.db)];
      const tx = withList.transactions.find((t) => t.originalDescription === shack.description)!;
      expect(isWaitingForReview(tx)).toBe(false);
      expect(without.transactions.filter(isWaitingForReview).length - withList.transactions.filter(isWaitingForReview).length).toBe(household.facts.guessed.length);

      const month = [tx.postedOn.slice(0, 7)];
      const [a] = computeCashflow(withList.transactions, withList.accounts, month);
      const [b] = computeCashflow(without.transactions, without.accounts, month);
      expect(a!.spendingCents).toBe(b!.spendingCents);
      expect((a!.spendingByCategory[shack.categoryId] ?? 0) - (b!.spendingByCategory[shack.categoryId] ?? 0)).toBe(-tx.amountCents);
      expect((b!.spendingByCategory.uncategorized ?? 0) - (a!.spendingByCategory.uncategorized ?? 0)).toBe(-tx.amountCents);
    } finally {
      await before.h.close();
    }
  });

  it("is edited like any other transaction, and undoing the edit returns it to the guess", async () => {
    const g = household.facts.guessed[3]!;
    const [before] = await byDescription(h.db, g.description);
    const { correctionId } = await correctTransaction(h.db, { transactionId: before!.id, readableName: "Family movie night", categoryId: "entertainment" });
    expect((await byDescription(h.db, g.description))[0]).toMatchObject({ name: "Family movie night", status: "manual" });
    await undoCorrection(h.db, correctionId, list);
    expect((await byDescription(h.db, g.description))[0]).toEqual(before);
  });

  it("a person's new rule replaces a guess it matches, and undoing the rule returns the guess", async () => {
    const g = household.facts.guessed[1]!;
    const [before] = await byDescription(h.db, g.description);
    const tx = { accountId: "checking", externalId: "other-shell", postedOn: "2026-11-28" as const, amountCents: -4_000, description: "SHELL OIL 57444000001 PEORIA IL", balanceCents: null };
    await ingest(h.db, { transactions: [tx] }, list);
    const [other] = await byDescription(h.db, tx.description);
    expect(other).toMatchObject({ name: "Shell", status: "provider" });

    const { correctionId } = await correctTransaction(h.db, { transactionId: before!.id, readableName: "Shell station", categoryId: "transport", rule: { pattern: "SHELL OIL", match: "contains" } });
    expect((await byDescription(h.db, tx.description))[0]).toMatchObject({ name: "Shell station", status: "rule" });
    await undoCorrection(h.db, correctionId, list);
    expect((await byDescription(h.db, g.description))[0]).toEqual(before);
    expect((await byDescription(h.db, tx.description))[0]).toEqual(other);
  });
});
