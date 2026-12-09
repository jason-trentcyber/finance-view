import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { eq, inArray } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { annotations, bankTransactions, transferLinks } from "@/db/schema";
import { FakeNamingProvider } from "@/naming/provider";
import { seedSynthetic, SyntheticSource } from "@/synthetic/seed";
import type { SyntheticHousehold } from "@/synthetic/household";
import { ingest } from "./ingest";
import { matchTransfers, type AccountKind } from "./transfers";

let h: DbHandle;
let household: SyntheticHousehold;
const provider = new FakeNamingProvider();
const fetchSpy = vi.fn(() => {
  throw new Error("no network call is allowed during naming");
});

beforeAll(async () => {
  vi.stubGlobal("fetch", fetchSpy);
  h = await openTestDb();
  household = (await seedSynthetic(h.db, { provider })).household;
});

afterAll(async () => {
  vi.unstubAllGlobals();
  await h.close();
});

async function annotationFor(description: string) {
  return h.db
    .select({ name: annotations.readableName, category: annotations.categoryId, status: annotations.status })
    .from(bankTransactions)
    .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
    .where(eq(bankTransactions.originalDescription, description));
}

describe("check 8: an invented merchant", () => {
  it("leaves a description no rule matches unnamed and puts it in the review queue", async () => {
    expect(household.facts.unmatchedDescriptions.length).toBeGreaterThan(0);
    for (const d of household.facts.unmatchedDescriptions) {
      const rows = await annotationFor(d);
      expect(rows, d).toHaveLength(1);
      expect(rows[0]).toEqual({ name: null, category: null, status: "needs_review" });
    }
  });

  it("names what the rules match, and asks the provider only about the rest", async () => {
    expect(await annotationFor("CORNER BEAN CAFE").then((r) => r[0])).toEqual({ name: "Corner Bean Cafe", category: "dining", status: "rule" });
    const asked = provider.calls.flat().map((c) => c.description);
    expect(new Set(asked)).toEqual(new Set([...household.facts.unmatchedDescriptions, ...household.facts.guessed.map((g) => g.description)]));
  });

  it("gives the provider the description and nothing else, and makes no network call", () => {
    for (const input of provider.calls.flat()) expect(Object.keys(input)).toEqual(["description"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("applies a confident provider answer, and keeps an uncertain one unnamed", async () => {
    const confident = new FakeNamingProvider({ "ZZ NEW SHOP 1": { confident: true, readableName: "New Shop", categoryId: "shopping" } });
    await ingest(
      h.db,
      {
        transactions: [
          { accountId: "checking", externalId: "t-new-1", postedOn: "2026-11-28", amountCents: -500, description: "ZZ NEW SHOP 1", balanceCents: null },
          { accountId: "checking", externalId: "t-new-2", postedOn: "2026-11-28", amountCents: -700, description: "ZZ UNKNOWN 2", balanceCents: null },
        ],
      },
      confident,
    );
    expect((await annotationFor("ZZ NEW SHOP 1"))[0]).toEqual({ name: "New Shop", category: "shopping", status: "provider" });
    expect((await annotationFor("ZZ UNKNOWN 2"))[0]).toEqual({ name: null, category: null, status: "needs_review" });
  });

  it("re-importing the same records inserts nothing", async () => {
    const before = await h.db.$count(bankTransactions);
    const result = await ingest(h.db, await new SyntheticSource(household).read(), new FakeNamingProvider());
    expect(result.inserted).toBe(0);
    expect(await h.db.$count(bankTransactions)).toBe(before);
  });
});

describe("transfer matching", () => {
  it("links card payments, own-account transfers and contributions on the seeded data", async () => {
    const links = await h.db.select().from(transferLinks);
    const kinds = links.reduce<Record<string, number>>((acc, l) => ({ ...acc, [l.kind]: (acc[l.kind] ?? 0) + 1 }), {});
    // 14 months of everyday-card payments, 13 of travel-card payments (Nov never arrived on the card), 14 contributions.
    expect(kinds.card_payment).toBe(14 + 13);
    expect(kinds.contribution).toBe(14);
    // 14 monthly checking->savings transfers plus one savings->checking.
    expect(kinds.transfer).toBe(15);

    const ids = links.flatMap((l) => [l.outTransactionId, l.inTransactionId]);
    const linked = await h.db.select().from(bankTransactions).where(inArray(bankTransactions.id, ids));
    for (const t of linked) expect(t.originalDescription).not.toMatch(/FRESHMART|REFUND|PAYROLL|INTEREST|SUMMIT AUTO|HARBOR HOME/);
  });

  const kinds: Record<string, AccountKind> = { chk: "deposit", sav: "deposit", card: "card", card2: "card", brk: "investment" };
  const kindOf = (id: string) => kinds[id] ?? "other";

  it("pairs only equal amounts within the window, out of a deposit account", () => {
    const pairs = matchTransfers(
      [
        { id: 1, accountId: "chk", postedOn: "2026-01-05", amountCents: -10000 },
        { id: 2, accountId: "card", postedOn: "2026-01-06", amountCents: 10000 },
        { id: 3, accountId: "chk", postedOn: "2026-01-05", amountCents: -2000 },
        { id: 4, accountId: "sav", postedOn: "2026-01-20", amountCents: 2000 }, // too late
        { id: 5, accountId: "card2", postedOn: "2026-02-01", amountCents: -4500 }, // a card purchase
        { id: 6, accountId: "card", postedOn: "2026-02-02", amountCents: 4500 }, // a refund on another card
        { id: 7, accountId: "chk", postedOn: "2026-03-01", amountCents: -999 },
        { id: 8, accountId: "chk", postedOn: "2026-03-01", amountCents: 999 }, // same account
      ],
      kindOf,
    );
    expect(pairs).toEqual([{ outTransactionId: 1, inTransactionId: 2, kind: "card_payment" }]);
  });

  it("pairs the closest dates, so an equal-amount payment days earlier cannot take the real one's partner", () => {
    // The seeded household has exactly this: a $385.00 car loan payment four days before a $385.00 card payment.
    const pairs = matchTransfers(
      [
        { id: 1, accountId: "chk", postedOn: "2025-10-08", amountCents: -38500 },
        { id: 2, accountId: "chk", postedOn: "2025-10-12", amountCents: -38500 },
        { id: 3, accountId: "card", postedOn: "2025-10-13", amountCents: 38500 },
      ],
      kindOf,
    );
    expect(pairs).toEqual([{ outTransactionId: 2, inTransactionId: 3, kind: "card_payment" }]);
  });

  it("never pairs a transaction a rule named as a loan payment, income or spending", () => {
    const pairs = matchTransfers(
      [
        { id: 1, accountId: "chk", postedOn: "2025-10-12", amountCents: -38500, categoryKind: "debt" },
        { id: 2, accountId: "card", postedOn: "2025-10-12", amountCents: 38500, categoryKind: "transfer" },
        { id: 3, accountId: "chk", postedOn: "2025-10-12", amountCents: -100, categoryKind: "spending" },
        { id: 4, accountId: "sav", postedOn: "2025-10-12", amountCents: 100, categoryKind: null },
      ],
      kindOf,
    );
    expect(pairs).toEqual([]);
  });

  it("uses each transaction once, giving the arrival to the closest departure", () => {
    const pairs = matchTransfers(
      [
        { id: 1, accountId: "chk", postedOn: "2026-01-02", amountCents: -50000 },
        { id: 2, accountId: "chk", postedOn: "2026-01-03", amountCents: -50000 },
        { id: 3, accountId: "brk", postedOn: "2026-01-03", amountCents: 50000 },
      ],
      kindOf,
    );
    expect(pairs).toEqual([{ outTransactionId: 2, inTransactionId: 3, kind: "contribution" }]);
  });
});
