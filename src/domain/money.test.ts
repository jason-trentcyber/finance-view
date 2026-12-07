import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openTestDb, type DbHandle } from "@/db/client";
import { seedSynthetic } from "@/synthetic/seed";
import type { SyntheticHousehold } from "@/synthetic/household";
import { loadLedger, type Ledger } from "@/server/ledger";
import { computeCashflow } from "./cashflow";
import { getCategory } from "./categories";
import { monthEnd, monthsBetween } from "./dates";
import type { LedgerAccount, LedgerBalance, LedgerTransaction } from "./ledger";
import { computeNetWorth } from "./networth";
import { valuationPeriods } from "./investments";

// ---- Fixture helpers ----------------------------------------------------------

const acct = (id: string, type: LedgerAccount["type"], cls: LedgerAccount["class"] = "asset"): LedgerAccount => ({
  id,
  name: id,
  institution: "Test",
  type,
  class: cls,
  source: type === "property" || type === "mortgage" ? "manual" : "synced",
  lastUpdatedAt: "2026-03-31T00:00:00Z",
});
const ACCOUNTS = [acct("chk", "checking"), acct("sav", "savings"), acct("card", "credit_card", "liability"), acct("brk", "brokerage")];

let nextId = 1;
const tx = (accountId: string, postedOn: string, amountCents: number, categoryId: string | null, transferKind: LedgerTransaction["transferKind"] = null): LedgerTransaction => ({
  id: nextId++,
  accountId,
  postedOn,
  amountCents,
  originalDescription: `${accountId} ${amountCents}`,
  readableName: categoryId,
  categoryId,
  status: categoryId ? "rule" : "needs_review",
  transferKind,
  transferWith: null,
  notTransferWith: [],
});

const salary = () => tx("chk", "2026-01-01", 500_000, "salary");
const purchases = () => [tx("card", "2026-01-05", -10_000, "groceries"), tx("card", "2026-01-12", -5_000, "dining")];
const jan = (txs: LedgerTransaction[], accountIds?: string[]) => computeCashflow(txs, ACCOUNTS, ["2026-01"], accountIds)[0]!;

// ---- Seeded household ---------------------------------------------------------

let h: DbHandle;
let household: SyntheticHousehold;
let ledger: Ledger;
beforeAll(async () => {
  h = await openTestDb();
  household = (await seedSynthetic(h.db)).household;
  ledger = await loadLedger(h.db);
});
afterAll(async () => h.close());

// ---- Check 1 ------------------------------------------------------------------

describe("check 1: card payments counted twice", () => {
  it("a month with card purchases and the bank debit that pays the card reports spending equal to the purchases only", () => {
    const m = jan([
      salary(),
      ...purchases(),
      tx("chk", "2026-01-25", -15_000, "card-payment", "card_payment"),
      tx("card", "2026-01-26", 15_000, "card-payment", "card_payment"),
    ]);
    expect(m.spendingCents).toBe(15_000);
    expect(m.incomeCents).toBe(500_000);
  });

  it("still counts the purchases once when the card's side of the payment never arrived", () => {
    // Linked by neither side; only the rule's category says it is a card payment.
    const m = jan([...purchases(), tx("chk", "2026-01-25", -15_000, "card-payment")]);
    expect(m.spendingCents).toBe(15_000);
  });

  it("holds on every month of the seeded household", () => {
    const months = monthsBetween("2025-10-01", ledger.today);
    const flows = computeCashflow(ledger.transactions, ledger.accounts, months);
    const byType = new Map(ledger.accounts.map((a) => [a.id, a.type]));
    for (const m of flows) {
      // Purchases and refunds on the cards, plus spending straight from the bank that is not a card payment.
      const cardSpend = ledger.transactions
        .filter((t) => t.postedOn.startsWith(m.month) && byType.get(t.accountId) === "credit_card" && t.categoryId !== "card-payment")
        .reduce((s, t) => s - t.amountCents, 0);
      const bankSpend = ledger.transactions
        .filter((t) => t.postedOn.startsWith(m.month) && (byType.get(t.accountId) === "checking" || byType.get(t.accountId) === "savings"))
        // Unnamed money out counts as uncategorized spending; a guess counts under the category it guessed.
        .filter((t) => t.amountCents < 0 && (t.categoryId === null || getCategory(t.categoryId)?.kind === "spending") && !t.transferKind)
        .reduce((s, t) => s - t.amountCents, 0);
      const cardPayments = ledger.transactions
        .filter((t) => t.postedOn.startsWith(m.month) && byType.get(t.accountId) === "checking" && t.categoryId === "card-payment")
        .reduce((s, t) => s - t.amountCents, 0);
      expect(cardPayments, m.month).toBeGreaterThan(0);
      expect(m.spendingCents, m.month).toBe(cardSpend + bankSpend);
    }
  });
});

// ---- Check 2 ------------------------------------------------------------------

describe("check 2: transfers counted as income or spending", () => {
  const base = () => [salary(), ...purchases()];
  const transfer = () => [tx("chk", "2026-01-16", -200_000, "transfer", "transfer"), tx("sav", "2026-01-16", 200_000, "transfer", "transfer")];

  it("moving money between two of the household's accounts changes neither income nor spending", () => {
    const without = jan(base());
    const withTransfer = jan([...base(), ...transfer()]);
    expect(withTransfer.incomeCents).toBe(without.incomeCents);
    expect(withTransfer.spendingCents).toBe(without.spendingCents);
  });

  it("holds when only one side is in the account filter", () => {
    expect(jan([...base(), ...transfer()], ["sav"]).incomeCents).toBe(0);
    expect(jan([...base(), ...transfer()], ["chk"]).spendingCents).toBe(0);
  });

  it("an investment contribution is not spending", () => {
    const m = jan([...base(), tx("chk", "2026-01-02", -50_000, "investment-contribution", "contribution"), tx("brk", "2026-01-03", 50_000, "investment-contribution", "contribution")]);
    expect(m.spendingCents).toBe(15_000);
  });

  it("a transfer the rules did not name is still excluded once linked", () => {
    const m = jan([...base(), tx("chk", "2026-01-16", -7_000, null, "transfer"), tx("sav", "2026-01-17", 7_000, null, "transfer")]);
    expect(m.incomeCents).toBe(500_000);
    expect(m.spendingCents).toBe(15_000);
  });
});

// ---- Check 3 ------------------------------------------------------------------

describe("check 3: refunds counted as income", () => {
  it("a refund reduces spending in its category and does not appear as income", () => {
    const m = jan([salary(), tx("card", "2026-01-03", -8_999, "shopping"), tx("card", "2026-01-04", -2_000, "shopping"), tx("card", "2026-01-11", 8_999, "shopping")]);
    expect(m.spendingByCategory.shopping).toBe(2_000);
    expect(m.spendingCents).toBe(2_000);
    expect(m.incomeCents).toBe(500_000);
    expect(m.incomeByCategory.shopping).toBeUndefined();
  });

  it("a refund in a later month reduces that month's spending in the category", () => {
    const [a, b] = computeCashflow([tx("card", "2026-01-30", -4_000, "shopping"), tx("card", "2026-02-03", 4_000, "shopping"), tx("card", "2026-02-05", -1_000, "dining")], ACCOUNTS, ["2026-01", "2026-02"]);
    expect(a!.spendingByCategory.shopping).toBe(4_000);
    expect(b!.spendingByCategory.shopping).toBe(-4_000);
    expect(b!.spendingCents).toBe(-3_000);
    expect(b!.incomeCents).toBe(0);
  });

  it("a refund paid into a bank account is still not income", () => {
    expect(jan([tx("chk", "2026-01-11", 3_000, "shopping")]).incomeCents).toBe(0);
  });

  it("holds for the seeded refunds", () => {
    const [feb] = computeCashflow(ledger.transactions, ledger.accounts, ["2026-02"]);
    const shopping = ledger.transactions
      .filter((t) => t.postedOn.startsWith("2026-02") && t.categoryId === "shopping")
      .reduce((s, t) => s - t.amountCents, 0);
    const refund = ledger.transactions.find((t) => t.originalDescription.includes("SHOPRIVER MKTP REFUND*REF4410"))!;
    expect(refund.amountCents).toBe(8_999);
    expect(feb!.spendingByCategory.shopping).toBe(shopping);
    expect(feb!.incomeByCategory.shopping).toBeUndefined();
    expect(Object.keys(feb!.incomeByCategory).sort()).toEqual(["interest", "salary"]);
  });
});

// ---- Check 4 ------------------------------------------------------------------

describe("check 4: net worth invented or zeroed", () => {
  const accounts = [acct("chk", "checking"), acct("card", "credit_card", "liability"), acct("home", "property"), acct("mtg", "mortgage", "liability"), acct("new", "savings")];
  const balances: LedgerBalance[] = [
    { accountId: "chk", asOf: "2026-01-31", balanceCents: 100_000, source: "statement" },
    { accountId: "chk", asOf: "2026-03-31", balanceCents: 130_000, source: "statement" },
    { accountId: "card", asOf: "2026-01-25", balanceCents: 20_000, source: "statement" },
    { accountId: "card", asOf: "2026-02-25", balanceCents: 25_000, source: "statement" },
    { accountId: "card", asOf: "2026-03-25", balanceCents: 30_000, source: "statement" },
    { accountId: "home", asOf: "2025-12-15", balanceCents: 50_000_000, source: "manual" },
    { accountId: "mtg", asOf: "2026-01-05", balanceCents: 40_000_000, source: "manual" },
    { accountId: "new", asOf: "2026-03-10", balanceCents: 5_000, source: "statement" },
  ];
  const [janP, febP, marP] = computeNetWorth(accounts, balances, ["2026-01", "2026-02", "2026-03"], "2026-12-31");

  it("equals assets minus debts from recorded balances", () => {
    expect(janP!.assetsCents).toBe(100_000 + 50_000_000);
    expect(janP!.liabilitiesCents).toBe(20_000 + 40_000_000);
    expect(janP!.netCents).toBe(100_000 + 50_000_000 - 20_000 - 40_000_000);
    expect(marP!.netCents).toBe(130_000 + 50_000_000 + 5_000 - 30_000 - 40_000_000);
  });

  it("carries the last known balance forward and marks it stale; never zero, never interpolated", () => {
    const chk = febP!.accounts.find((a) => a.accountId === "chk")!;
    expect(chk.balanceCents).toBe(100_000); // not 0, and not 115_000
    expect(chk.stale).toBe(true);
    expect(chk.asOf).toBe("2026-01-31");
    expect(febP!.accounts.find((a) => a.accountId === "card")!.stale).toBe(false);
  });

  it("leaves out an account with no balance yet instead of counting it as zero", () => {
    expect(janP!.missing).toEqual(["new"]);
    expect(janP!.accounts.some((a) => a.accountId === "new")).toBe(false);
  });

  it("a manual balance carries its as-of date", () => {
    const home = marP!.accounts.find((a) => a.accountId === "home")!;
    expect(home).toMatchObject({ source: "manual", asOf: "2025-12-15", stale: true });
  });

  it("holds on the seeded household at every month end", () => {
    const months = monthsBetween("2025-10-01", ledger.today);
    const points = computeNetWorth(ledger.accounts, ledger.balances, months, ledger.today);
    const cls = new Map(ledger.accounts.map((a) => [a.id, a.class]));
    for (const p of points) {
      let expected = 0;
      for (const a of ledger.accounts) {
        const recorded = household.balances.filter((b) => b.accountId === a.id && b.asOf <= p.date).sort((x, y) => (x.asOf < y.asOf ? -1 : 1)).at(-1);
        expect(recorded, `${a.id} ${p.month}`).toBeDefined();
        expected += (cls.get(a.id) === "asset" ? 1 : -1) * recorded!.balanceCents;
      }
      expect(p.netCents, p.month).toBe(expected);
      expect(p.missing).toEqual([]);
      expect(p.accounts.every((a) => a.balanceCents !== 0)).toBe(true);
    }
    // The 401(k) reports quarterly, so November 2025 carries September forward and is stale.
    const nov = points.find((p) => p.month === "2025-11")!.accounts.find((a) => a.accountId === "retirement")!;
    expect(nov).toMatchObject({ asOf: "2025-09-30", stale: true });
    expect(points.find((p) => p.month === "2025-12")!.accounts.find((a) => a.accountId === "retirement")!.stale).toBe(false);
    // The current month is valued at today, not at a month end that has not happened.
    expect(points.at(-1)!.date).toBe(ledger.today);
    expect(points.at(-2)!.date).toBe(monthEnd(points.at(-2)!.month));
  });
});

// ---- Check 5 ------------------------------------------------------------------

describe("check 5: a deposit shown as a gain", () => {
  it("a contribution in a month with flat prices is a contribution with zero market change", () => {
    const [p] = valuationPeriods(
      "brk",
      [
        { accountId: "brk", asOf: "2026-01-31", balanceCents: 1_000_000, source: "statement" },
        { accountId: "brk", asOf: "2026-02-28", balanceCents: 1_050_000, source: "statement" },
      ],
      [{ accountId: "brk", postedOn: "2026-02-03", amountCents: 50_000, categoryId: "investment-contribution" }],
    );
    expect(p).toMatchObject({ contributionsCents: 50_000, marketChangeCents: 0, changeCents: 50_000 });
  });

  it("a fall in prices in the same month shows as a negative market change, not hidden by the deposit", () => {
    const [p] = valuationPeriods(
      "brk",
      [
        { accountId: "brk", asOf: "2026-01-31", balanceCents: 1_000_000, source: "statement" },
        { accountId: "brk", asOf: "2026-02-28", balanceCents: 1_020_000, source: "statement" },
      ],
      [{ accountId: "brk", postedOn: "2026-02-03", amountCents: 50_000, categoryId: "investment-contribution" }],
    );
    expect(p).toMatchObject({ contributionsCents: 50_000, marketChangeCents: -30_000, changeCents: 20_000 });
  });

  // Issue #6: income and fees inside the account are not money the household put in.
  it("a dividend, interest and a fee inside the account are not contributions; they are change the household did not put in", () => {
    const [p] = valuationPeriods(
      "brk",
      [
        { accountId: "brk", asOf: "2026-01-31", balanceCents: 1_000_000, source: "statement" },
        { accountId: "brk", asOf: "2026-02-28", balanceCents: 1_051_800, source: "statement" },
      ],
      [
        { accountId: "brk", postedOn: "2026-02-03", amountCents: 50_000, categoryId: "investment-contribution" },
        { accountId: "brk", postedOn: "2026-02-10", amountCents: 2_000, categoryId: "dividends" },
        { accountId: "brk", postedOn: "2026-02-15", amountCents: 300, categoryId: "interest" },
        { accountId: "brk", postedOn: "2026-02-20", amountCents: -500, categoryId: "fees" },
      ],
    );
    // Prices were flat: the 1,800 the deposit does not explain is the dividend and interest less the fee.
    expect(p).toMatchObject({ contributionsCents: 50_000, marketChangeCents: 1_800, changeCents: 51_800 });
  });

  it("a withdrawal is a negative contribution, and a deposit nobody has named yet still counts as one", () => {
    const [p] = valuationPeriods(
      "brk",
      [
        { accountId: "brk", asOf: "2026-01-31", balanceCents: 1_000_000, source: "statement" },
        { accountId: "brk", asOf: "2026-02-28", balanceCents: 1_010_000, source: "statement" },
      ],
      [
        { accountId: "brk", postedOn: "2026-02-03", amountCents: 30_000, categoryId: null },
        { accountId: "brk", postedOn: "2026-02-12", amountCents: -20_000, categoryId: "transfer" },
      ],
    );
    expect(p).toMatchObject({ contributionsCents: 10_000, marketChangeCents: 0 });
  });

  it("holds for the seeded brokerage in its flat-price month", () => {
    const periods = valuationPeriods("brokerage", ledger.balances, ledger.transactions);
    const flat = periods.find((p) => p.to.startsWith(household.facts.flatPriceMonth))!;
    expect(flat.contributionsCents).toBe(household.facts.monthlyContributionCents);
    expect(flat.marketChangeCents).toBe(0);
    // And every period adds up: change = contributions + market change.
    for (const p of periods) expect(p.changeCents).toBe(p.contributionsCents + p.marketChangeCents);
    expect(periods.filter((p) => p.marketChangeCents !== 0).length).toBeGreaterThan(5);
  });

  it("the seeded brokerage's contributions equal only the money moved in from checking, with its dividends and fee left out", () => {
    const { brokerageDividends, brokerageFee, monthlyContributionCents } = household.facts;
    const inAccount = ledger.transactions.filter((t) => t.accountId === "brokerage");
    const dividends = inAccount.filter((t) => t.originalDescription === brokerageDividends.description);
    const fees = inAccount.filter((t) => t.originalDescription === brokerageFee.description);
    expect(dividends.map((t) => t.categoryId)).toEqual(brokerageDividends.dates.map(() => "dividends"));
    expect(fees.map((t) => [t.categoryId, t.amountCents])).toEqual([["fees", brokerageFee.amountCents]]);

    // What left checking for the brokerage: the other side of each linked contribution.
    const sentFromChecking = ledger.transactions
      .filter((t) => t.accountId === "checking" && t.transferKind === "contribution")
      .reduce((s, t) => s - t.amountCents, 0);
    expect(sentFromChecking).toBe(monthlyContributionCents * monthsBetween(household.transactions[0]!.postedOn, household.asOf).length);

    const periods = valuationPeriods("brokerage", ledger.balances, ledger.transactions);
    const contributions = periods.reduce((s, p) => s + p.contributionsCents, 0);
    expect(contributions).toBe(sentFromChecking);
    // Counting every transaction, as before, would overstate what the household put in by exactly the income less the fee.
    const everything = inAccount.reduce((s, t) => s + t.amountCents, 0);
    expect(everything - contributions).toBe(brokerageDividends.totalCents + brokerageFee.amountCents);
    expect(brokerageDividends.totalCents + brokerageFee.amountCents).toBeGreaterThan(0);
    // A dividend month: the change the household did not put in includes the dividend, and the contribution is still one deposit.
    const january = periods.find((p) => p.to.startsWith("2026-01"))!;
    expect(brokerageDividends.dates[0]).toMatch(/^2026-01/);
    expect(january.contributionsCents).toBe(monthlyContributionCents);
  });
});
