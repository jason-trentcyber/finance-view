import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { balanceClasses, balances } from "@/db/schema";
import { monthKey, type IsoDate } from "@/domain/dates";
import { computeNetWorth } from "@/domain/networth";
import { FakeNamingProvider } from "@/naming/provider";
import { loadLedger } from "@/server/ledger";
import { parseAccessUrl, type Fetch, type SimplefinAccountType } from "./simplefin";
import { accountId, syncSimplefin, type AccountChoices } from "./simplefin-sync";
import { rebuild } from "./statements";

// Issue #65: correcting an account's type in the accounts file also corrects the balances already stored.
// Everything here is invented: the institutions, the accounts, the credential and every amount.
const ACCESS = parseAccessUrl("https://demo-user-65:demo-secret-pw-65@bridge.example.test/simplefin");
const D1: IsoDate = "2026-03-02";
const D2: IsoDate = "2026-03-03";
const D3: IsoDate = "2026-03-10";
const D4: IsoDate = "2026-03-11";
const unix = (d: IsoDate) => Date.parse(`${d}T12:00:00Z`) / 1000;

/** A stand-in for the Bridge on one day: each account reports the balance given, dated that day, and no transactions. */
function bridgeOn(day: IsoDate, reported: Record<string, string>): Fetch {
  return async () => {
    return {
      status: 200,
      json: async () => ({
        errlist: [],
        connections: [{ conn_id: "c1", org_name: "Harbor Bank (invented)" }],
        accounts: Object.entries(reported).map(([id, balance]) => ({ id, name: id, conn_id: "c1", currency: "USD", balance, "balance-date": unix(day), transactions: [] })),
      }),
    };
  };
}

const choicesOf = (types: Record<string, SimplefinAccountType>): AccountChoices => Object.fromEntries(Object.entries(types).map(([id, type]) => [id, { name: id, type }]));

async function sync(h: DbHandle, day: IsoDate, types: Record<string, SimplefinAccountType>, reported: Record<string, string>) {
  const result = await syncSimplefin(h.db, { access: ACCESS, choices: choicesOf(types), fetch: bridgeOn(day, reported), provider: new FakeNamingProvider(), today: day });
  expect(result.status).toBe("synced");
}

/** Net worth on one day, the way the dashboard computes it, from what the ledger reads. */
async function netWorthOn(h: DbHandle, day: IsoDate) {
  const ledger = await loadLedger(h.db);
  const [point] = computeNetWorth(ledger.accounts, ledger.balances, [monthKey(day)], day);
  return point!;
}

async function storedBalances(h: DbHandle, id: string) {
  return h.db.select().from(balances).where(eq(balances.accountId, id)).orderBy(balances.asOf);
}

const CARD = "ACT-card";
const LOAN = "ACT-loan";
const SAVINGS = "ACT-savings";

describe("issue #65: a card first marked as checking, then corrected", () => {
  let h: DbHandle;
  const before: Record<string, Awaited<ReturnType<typeof storedBalances>>> = {};
  const afterCorrection: Record<IsoDate, number> = {};

  beforeAll(async () => {
    h = await openTestDb();
    const wrong = { [CARD]: "checking", [LOAN]: "loan", [SAVINGS]: "savings" } as const;
    await sync(h, D1, wrong, { [CARD]: "-1234.56", [LOAN]: "-8000.00", [SAVINGS]: "5000.00" });
    await sync(h, D2, wrong, { [CARD]: "-1300.00", [LOAN]: "-8000.00", [SAVINGS]: "5000.00" });
    // A balance a person typed on the card while it was still marked as checking.
    await h.db.insert(balances).values({ accountId: accountId(CARD), asOf: "2026-03-05", balanceCents: 125_000, source: "manual" });
    for (const id of [CARD, LOAN, SAVINGS]) before[id] = await storedBalances(h, accountId(id));

    await sync(h, D3, { ...wrong, [CARD]: "credit_card" }, { [CARD]: "-1310.25", [LOAN]: "-8000.00", [SAVINGS]: "5000.00" });
    for (const d of [D1, D2, D3]) afterCorrection[d] = (await netWorthOn(h, d)).netCents;
  });
  afterAll(async () => h.close());

  it("check 1: net worth on each of the three days counts the card's amount as owed", async () => {
    const owed = { [D1]: 123_456, [D2]: 130_000, [D3]: 131_025 };
    for (const [day, cents] of Object.entries(owed)) {
      const point = await netWorthOn(h, day);
      expect(point.accounts.find((a) => a.accountId === accountId(CARD)), day).toMatchObject({ asOf: day, balanceCents: cents });
      expect(point.liabilitiesCents, day).toBe(800_000 + cents);
      expect(point.netCents, day).toBe(500_000 - 800_000 - cents);
    }
  });

  it("check 1: the balances stored before the correction are not changed", async () => {
    const stored = await storedBalances(h, accountId(CARD));
    expect(stored.filter((b) => b.asOf !== D3)).toEqual(before[CARD]);
    expect(stored.map((b) => [b.asOf, b.balanceCents])).toEqual([
      [D1, -123_456],
      [D2, -130_000],
      ["2026-03-05", 125_000],
      [D3, 131_025],
    ]);
  });

  it("check 2: further syncs leave the three days as they were after the first corrected sync", async () => {
    const recorded = await h.db.select().from(balanceClasses).orderBy(balanceClasses.accountId, balanceClasses.asOf);
    const corrected = { [CARD]: "credit_card", [LOAN]: "loan", [SAVINGS]: "savings" } as const;
    await sync(h, D3, corrected, { [CARD]: "-1310.25", [LOAN]: "-8000.00", [SAVINGS]: "5000.00" });
    await sync(h, D4, corrected, { [CARD]: "-1400.00", [LOAN]: "-8000.00", [SAVINGS]: "5000.00" });
    await sync(h, D4, corrected, { [CARD]: "-1400.00", [LOAN]: "-8000.00", [SAVINGS]: "5000.00" });
    for (const d of [D1, D2, D3]) expect((await netWorthOn(h, d)).netCents, d).toBe(afterCorrection[d]);
    expect(await h.db.select().from(balanceClasses).orderBy(balanceClasses.accountId, balanceClasses.asOf)).toEqual(recorded);
    expect((await netWorthOn(h, D4)).netCents).toBe(500_000 - 800_000 - 140_000);
  });

  it("check 3: a loan and a savings account whose types never changed keep the same stored and read balances", async () => {
    const ledger = await loadLedger(h.db);
    for (const id of [LOAN, SAVINGS]) {
      const stored = await storedBalances(h, accountId(id));
      expect(stored.filter((b) => b.asOf <= D2)).toEqual(before[id]);
      const read = ledger.balances.filter((b) => b.accountId === accountId(id)).sort((a, b) => (a.asOf < b.asOf ? -1 : 1));
      expect(read.map((b) => b.balanceCents)).toEqual(stored.map((b) => b.balanceCents));
    }
    expect(before[LOAN]!.map((b) => b.balanceCents)).toEqual([800_000, 800_000]);
    expect(before[SAVINGS]!.map((b) => b.balanceCents)).toEqual([500_000, 500_000]);
    expect(await h.db.select().from(balanceClasses).where(sql`${balanceClasses.accountId} <> ${accountId(CARD)}`)).toEqual([]);
  });

  it("check 5: a balance a person typed on the corrected account is unchanged, stored and read", async () => {
    const [stored] = (await storedBalances(h, accountId(CARD))).filter((b) => b.source === "manual");
    expect(stored).toEqual(before[CARD]!.find((b) => b.source === "manual"));
    expect(stored!.balanceCents).toBe(125_000);
    const point = await netWorthOn(h, "2026-03-05");
    expect(point.accounts.find((a) => a.accountId === accountId(CARD))).toMatchObject({ asOf: "2026-03-05", balanceCents: 125_000, source: "manual" });
  });

  it("what a balance was stored as cannot be changed or removed", async () => {
    const attempts = [
      h.db.update(balanceClasses).set({ class: "liability" }),
      h.db.delete(balanceClasses),
      h.db.execute(sql`truncate balance_classes`),
    ];
    for (const attempt of attempts) {
      const error = await attempt.then(() => null, (e: Error & { cause?: Error }) => `${e.message} ${e.cause?.message ?? ""}`);
      expect(error).toMatch(/the class a balance was stored under is fixed/);
    }
  });

  it("a rebuild from the banks' files carries what each balance was stored as", async () => {
    const into = await openTestDb();
    try {
      await rebuild(h.db, into.db, { files: [], accounts: [], untouched: [], transactions: [] }, new FakeNamingProvider());
      for (const d of [D1, D2, D3]) expect((await netWorthOn(into, d)).netCents, d).toBe(afterCorrection[d]);
    } finally {
      await into.close();
    }
  });
});

describe("issue #65, check 4: a checking account first marked as a card, then corrected", () => {
  let h: DbHandle;
  const ACCT = "ACT-mismarked";

  beforeAll(async () => {
    h = await openTestDb();
    await sync(h, D1, { [ACCT]: "credit_card" }, { [ACCT]: "500.00" });
    await sync(h, D2, { [ACCT]: "credit_card" }, { [ACCT]: "500.00" });
    await sync(h, D3, { [ACCT]: "checking" }, { [ACCT]: "500.00" });
  });
  afterAll(async () => h.close());

  it("counts the amount as owned on all three days", async () => {
    for (const day of [D1, D2, D3]) {
      const point = await netWorthOn(h, day);
      expect(point.accounts.find((a) => a.accountId === accountId(ACCT)), day).toMatchObject({ asOf: day, balanceCents: 50_000 });
      expect(point, day).toMatchObject({ assetsCents: 50_000, liabilitiesCents: 0, netCents: 50_000 });
    }
    // Stored as the wrong type gave them, and left so.
    expect((await storedBalances(h, accountId(ACCT))).map((b) => b.balanceCents)).toEqual([-50_000, -50_000, 50_000]);
  });
});

describe("issue #65: a class corrected, then changed back", () => {
  let h: DbHandle;
  const ACCT = "ACT-changed-back";

  beforeAll(async () => {
    h = await openTestDb();
    await sync(h, D1, { [ACCT]: "checking" }, { [ACCT]: "-1234.56" });
    await sync(h, D2, { [ACCT]: "checking" }, { [ACCT]: "-1300.00" });
    await sync(h, D3, { [ACCT]: "credit_card" }, { [ACCT]: "-1310.25" });
    await sync(h, D4, { [ACCT]: "checking" }, { [ACCT]: "-1400.00" });
  });
  afterAll(async () => h.close());

  it("reads every day, from each period, with the sign the current class expects", async () => {
    // Checking again: the Bridge's negative balance is a negative amount owned, on every day.
    const owned = { [D1]: -123_456, [D2]: -130_000, [D3]: -131_025, [D4]: -140_000 };
    for (const [day, cents] of Object.entries(owned)) {
      const point = await netWorthOn(h, day);
      expect(point.accounts.find((a) => a.accountId === accountId(ACCT)), day).toMatchObject({ asOf: day, balanceCents: cents });
      expect(point, day).toMatchObject({ assetsCents: cents, liabilitiesCents: 0, netCents: cents });
    }
  });

  it("keeps the class each balance was first recorded under, and a further sync adds nothing", async () => {
    const recorded = () => h.db.select({ asOf: balanceClasses.asOf, class: balanceClasses.class }).from(balanceClasses).orderBy(balanceClasses.asOf);
    expect(await recorded()).toEqual([
      { asOf: D1, class: "asset" },
      { asOf: D2, class: "asset" },
      { asOf: D3, class: "liability" },
    ]);
    await sync(h, D4, { [ACCT]: "checking" }, { [ACCT]: "-1400.00" });
    expect(await recorded()).toHaveLength(3);
    expect((await storedBalances(h, accountId(ACCT))).map((b) => b.balanceCents)).toEqual([-123_456, -130_000, 131_025, -140_000]);
  });
});
