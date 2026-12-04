import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openDb, openTestDb, type DbHandle } from "@/db/client";
import { seedSynthetic } from "@/synthetic/seed";
import type { SyntheticHousehold } from "@/synthetic/household";
import { loadLedger, type Ledger } from "@/server/ledger";
import { getRecurring, setRecurringDecision } from "@/server/recurring";
import { addMonths } from "./dates";
import type { LedgerAccount, LedgerTransaction } from "./ledger";
import { detectRecurring } from "./recurring";

const card: LedgerAccount = { id: "card", name: "Card", institution: "T", type: "credit_card", class: "liability", source: "synced", lastUpdatedAt: "2026-06-01T00:00:00Z" };
const chk: LedgerAccount = { ...card, id: "chk", type: "checking", class: "asset" };
let id = 1;
const charge = (postedOn: string, cents: number, name: string, categoryId = "subscriptions", accountId = "card"): LedgerTransaction => ({
  id: id++,
  accountId,
  postedOn,
  amountCents: -cents,
  originalDescription: name.toUpperCase(),
  readableName: name,
  categoryId,
  status: "rule",
  transferKind: null,
  transferWith: null,
  notTransferWith: [],
});
const monthly = (name: string, from: string, n: number, cents: (i: number) => number, day = 14) =>
  Array.from({ length: n }, (_, i) => charge(addMonths(from, i, day), cents(i), name));

describe("check 6: recurring charges missed or imagined", () => {
  it("detects a monthly charge with its cadence and next expected date", () => {
    const [s] = detectRecurring(monthly("Streamer", "2026-01-14", 5, () => 999), [card], "2026-05-20");
    expect(s).toMatchObject({ name: "Streamer", cadence: "monthly", lastDate: "2026-05-14", nextExpected: "2026-06-14", status: "active", priceChange: null, amountVaries: false });
  });

  it("detects an annual charge with its next expected date", () => {
    const [s] = detectRecurring([charge("2025-03-02", 11900, "Vault"), charge("2026-03-02", 11900, "Vault")], [card], "2026-05-20");
    expect(s).toMatchObject({ cadence: "annual", nextExpected: "2027-03-02", status: "active" });
  });

  it("flags a price change from one steady price to another", () => {
    const [s] = detectRecurring(monthly("Streamer", "2026-01-14", 6, (i) => (i < 4 ? 1299 : 1549)), [card], "2026-06-20");
    expect(s!.priceChange).toEqual({ fromCents: 1299, toCents: 1549, firstChargedOn: "2026-05-14" });
  });

  it("marks a bill whose amount moves every month as varying, not as a price change", () => {
    const [s] = detectRecurring(monthly("Power", "2026-01-12", 5, (i) => 9000 + i * 731, 12), [card], "2026-05-20");
    expect(s).toMatchObject({ amountVaries: true, priceChange: null });
  });

  it("a charge that has stopped does not keep projecting a next date", () => {
    const [s] = detectRecurring(monthly("Gym", "2026-01-01", 4, () => 4500, 1), [card], "2026-11-28");
    expect(s).toMatchObject({ status: "stopped", nextExpected: null, lastDate: "2026-04-01" });
  });

  it("does not imagine a series from irregular purchases or from too few charges", () => {
    const irregular = ["2026-01-03", "2026-01-09", "2026-02-20", "2026-03-01", "2026-03-30"].map((d) => charge(d, 4000, "Grocer", "groceries"));
    const twoMonthly = monthly("Once", "2026-01-14", 2, () => 500);
    expect(detectRecurring([...irregular, ...twoMonthly], [card], "2026-04-01")).toEqual([]);
  });

  it("does not treat a monthly card payment or transfer as a recurring charge", () => {
    const payments = monthly("Card payment", "2026-01-05", 5, () => 50000).map((t) => ({ ...t, accountId: "chk", categoryId: "card-payment", transferKind: "card_payment" as const }));
    expect(detectRecurring(payments, [chk], "2026-06-01")).toEqual([]);
  });
});

describe("check 6 on the seeded household", () => {
  let h: DbHandle;
  let household: SyntheticHousehold;
  let ledger: Ledger;
  beforeAll(async () => {
    h = await openTestDb();
    household = (await seedSynthetic(h.db)).household;
    ledger = await loadLedger(h.db);
  });
  afterAll(async () => h.close());

  const find = (name: string) => detectRecurring(ledger.transactions, ledger.accounts, ledger.today).find((s) => s.name === name);

  it("finds subscriptions, utilities, insurance and loan payments", () => {
    for (const name of ["Streamflix", "Tunebox Music", "Northwind Mobile", "City Power & Light", "Aqua Utility District", "Guardian Mutual car insurance", "Harbor Home Loans mortgage", "Summit Auto Finance"]) {
      expect(find(name), name).toMatchObject({ cadence: "monthly", status: "active" });
    }
    expect(find("Harbor Home Loans mortgage")!.kind).toBe("debt");
    // October's car loan payment equals that day's travel-card payment; it must not be taken for a transfer.
    expect(find("Summit Auto Finance")!.occurrences).toHaveLength(14);
  });

  it("flags the price change, stops the cancelled one and projects the annual one", () => {
    const pc = household.facts.priceChange;
    expect(find("Streamflix")!.priceChange).toEqual({ fromCents: pc.fromCents, toCents: pc.toCents, firstChargedOn: pc.firstNewCharge });
    expect(find("Ironworks Gym")).toMatchObject({ status: "stopped", nextExpected: null, lastDate: household.facts.stoppedSubscription.lastCharge });
    expect(find("CloudVault annual plan")).toMatchObject({ cadence: "annual", nextExpected: "2027-11-12", status: "active" });
  });

  it("does not imagine recurring charges from everyday spending or transfers", () => {
    const names = detectRecurring(ledger.transactions, ledger.accounts, ledger.today).map((s) => s.name);
    for (const n of ["FreshMart", "Corner Bean Cafe", "QuickFuel", "ShopRiver", "Luna Taqueria", "Everyday card payment", "Transfer between own accounts", "Brokerage contribution"]) {
      expect(names).not.toContain(n);
    }
  });
});

describe("check 6: a confirm or dismiss persists", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "fv-recurring-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("survives closing and reopening the database", async () => {
    const first = await openDb({ url: "", dir });
    await seedSynthetic(first.db);
    const series = await getRecurring(first.db, await loadLedger(first.db));
    const streamflix = series.find((s) => s.name === "Streamflix")!;
    const gym = series.find((s) => s.name === "Ironworks Gym")!;
    expect(streamflix.decision).toBeNull();
    await setRecurringDecision(first.db, { seriesKey: streamflix.key, decision: "confirmed" });
    await setRecurringDecision(first.db, { seriesKey: gym.key, decision: "dismissed" });
    await first.close();

    const second = await openDb({ url: "", dir });
    const again = await getRecurring(second.db, await loadLedger(second.db));
    expect(again.find((s) => s.key === streamflix.key)!.decision).toBe("confirmed");
    expect(again.find((s) => s.key === gym.key)!.decision).toBe("dismissed");
    await setRecurringDecision(second.db, { seriesKey: gym.key, decision: null });
    expect((await getRecurring(second.db, await loadLedger(second.db))).find((s) => s.key === gym.key)!.decision).toBeNull();
    await second.close();
  });

  it("rejects a decision that is not confirm, dismiss or clear", async () => {
    const t = await openTestDb();
    await expect(setRecurringDecision(t.db, { seriesKey: "monthly:x", decision: "deleted" as never })).rejects.toThrow();
    await t.close();
  });
});
