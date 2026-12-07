/**
 * A deterministic synthetic household. Every name, institution and amount is
 * invented. The same seed always produces the same household, byte for byte.
 *
 * It covers October 2025 to the household's "today", 2026-11-28 (14 months),
 * and deliberately includes the cases the money rules have to get right:
 * own-account transfers, card payments, refunds, investment contributions,
 * dividends and a fee inside the brokerage,
 * a month with flat prices, a subscription whose price changes, one that
 * stops, an annual charge, an account that has gone stale, quarterly-only
 * statements, manual balances, and descriptions no rule matches.
 */
import type { CategoryId } from "@/domain/categories";
import { addDays, daysInMonth, isoDate, monthEnd, monthsBetween, type IsoDate } from "@/domain/dates";

export const DEFAULT_SEED = 20261130;
export const START: IsoDate = "2025-10-01";
export const AS_OF: IsoDate = "2026-11-28";
/** The travel card stopped syncing here, so it is stale on AS_OF. */
const TRAVEL_LAST_SYNC: IsoDate = "2026-11-10";
/** The 401(k) only sends quarterly statements; its last one covers this date. */
const RETIREMENT_LAST_SYNC: IsoDate = "2026-09-30";

export type AccountType =
  | "checking"
  | "savings"
  | "credit_card"
  | "brokerage"
  | "retirement"
  | "property"
  | "vehicle"
  | "mortgage"
  | "loan";

export interface SeedAccount {
  id: string;
  name: string;
  institution: string;
  type: AccountType;
  class: "asset" | "liability";
  source: "synced" | "manual";
  lastUpdatedAt: string;
  sortOrder: number;
}

export interface SeedTransaction {
  accountId: string;
  externalId: string;
  postedOn: IsoDate;
  amountCents: number;
  description: string;
  balanceCents: number | null;
}

export interface SeedBalance {
  accountId: string;
  asOf: IsoDate;
  balanceCents: number;
  source: "statement" | "manual";
}

export interface SeedSecurity {
  symbol: string;
  name: string;
  assetClass: "us_equity" | "intl_equity" | "bonds" | "cash" | "target_date";
}

export interface SeedHolding {
  accountId: string;
  asOf: IsoDate;
  symbol: string;
  quantity: number;
  priceCents: number;
  valueCents: number;
}

export interface SeedRule {
  pattern: string;
  readableName: string;
  categoryId: CategoryId;
}

export interface SyntheticHousehold {
  seed: number;
  asOf: IsoDate;
  accounts: SeedAccount[];
  transactions: SeedTransaction[];
  balances: SeedBalance[];
  securities: SeedSecurity[];
  holdings: SeedHolding[];
  rules: SeedRule[];
  /** Facts the generator guarantees, so tests can find the interesting months. */
  facts: {
    flatPriceMonth: string;
    monthlyContributionCents: number;
    /** Posted inside the brokerage, so not money the household put in. None falls in the flat-price month. */
    brokerageDividends: { description: string; dates: IsoDate[]; totalCents: number };
    brokerageFee: { description: string; postedOn: IsoDate; amountCents: number };
    priceChange: { description: string; fromCents: number; toCents: number; firstNewCharge: IsoDate };
    stoppedSubscription: { description: string; lastCharge: IsoDate };
    annualCharge: { description: string; dates: IsoDate[]; amountCents: number };
    staleAccountId: string;
    unmatchedDescriptions: string[];
    /** Descriptions the built-in merchant list names as a guess, with the name and category it gives. */
    guessed: { description: string; readableName: string; categoryId: string }[];
  };
}

/** mulberry32: small, fast and fully determined by its seed. */
function prng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)),
    cents: (minDollars: number, maxDollars: number) => Math.round((minDollars + next() * (maxDollars - minDollars)) * 100),
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
  };
}

export const ACCOUNTS: Omit<SeedAccount, "lastUpdatedAt">[] = [
  { id: "checking", name: "Everyday checking", institution: "Harbor Bank", type: "checking", class: "asset", source: "synced", sortOrder: 1 },
  { id: "savings", name: "Rainy day savings", institution: "Meadow Credit Union", type: "savings", class: "asset", source: "synced", sortOrder: 2 },
  { id: "card-everyday", name: "Everyday card", institution: "Harbor Bank", type: "credit_card", class: "liability", source: "synced", sortOrder: 3 },
  { id: "card-travel", name: "Travel card", institution: "Summit Card Services", type: "credit_card", class: "liability", source: "synced", sortOrder: 4 },
  { id: "brokerage", name: "Brokerage", institution: "Lantern Investments", type: "brokerage", class: "asset", source: "synced", sortOrder: 5 },
  { id: "retirement", name: "401(k)", institution: "Keystone Retirement", type: "retirement", class: "asset", source: "synced", sortOrder: 6 },
  { id: "home", name: "Home", institution: "Manual entry", type: "property", class: "asset", source: "manual", sortOrder: 7 },
  { id: "car", name: "Car", institution: "Manual entry", type: "vehicle", class: "asset", source: "manual", sortOrder: 8 },
  { id: "mortgage", name: "Mortgage", institution: "Manual entry", type: "mortgage", class: "liability", source: "manual", sortOrder: 9 },
  { id: "car-loan", name: "Vehicle loan", institution: "Manual entry", type: "loan", class: "liability", source: "manual", sortOrder: 10 },
];

export const SEED_RULES: SeedRule[] = [
  { pattern: "ACME ROBOTICS PAYROLL", readableName: "Acme Robotics salary", categoryId: "salary" },
  { pattern: "BRIGHTPATH CLINIC DIR DEP", readableName: "Brightpath Clinic salary", categoryId: "salary" },
  { pattern: "INTEREST PAYMENT", readableName: "Savings interest", categoryId: "interest" },
  { pattern: "HARBOR HOME LOANS", readableName: "Harbor Home Loans mortgage", categoryId: "loan-payment" },
  { pattern: "SUMMIT AUTO FINANCE", readableName: "Summit Auto Finance", categoryId: "loan-payment" },
  { pattern: "CITY POWER & LIGHT", readableName: "City Power & Light", categoryId: "utilities" },
  { pattern: "AQUA UTILITY DIST", readableName: "Aqua Utility District", categoryId: "utilities" },
  { pattern: "NORTHWIND MOBILE", readableName: "Northwind Mobile", categoryId: "utilities" },
  { pattern: "GUARDIAN MUTUAL AUTO INS", readableName: "Guardian Mutual car insurance", categoryId: "insurance" },
  { pattern: "ONLINE TRANSFER", readableName: "Transfer between own accounts", categoryId: "transfer" },
  { pattern: "HARBOR CARD AUTOPAY", readableName: "Everyday card payment", categoryId: "card-payment" },
  { pattern: "AUTOPAY PAYMENT - THANK YOU", readableName: "Card payment received", categoryId: "card-payment" },
  { pattern: "SUMMIT CARD SVCS", readableName: "Travel card payment", categoryId: "card-payment" },
  { pattern: "ONLINE PAYMENT RECEIVED", readableName: "Card payment received", categoryId: "card-payment" },
  { pattern: "LANTERN INVEST ACH", readableName: "Brokerage contribution", categoryId: "investment-contribution" },
  { pattern: "ACH DEPOSIT FROM HARBOR BANK", readableName: "Contribution from checking", categoryId: "investment-contribution" },
  { pattern: "EMPLOYEE 401K CONTRIB", readableName: "401(k) contribution", categoryId: "investment-contribution" },
  { pattern: "EMPLOYER MATCH", readableName: "Employer 401(k) match", categoryId: "investment-contribution" },
  { pattern: "DIVIDEND LTMX", readableName: "Lantern Total Market dividend", categoryId: "dividends" },
  { pattern: "ADVISORY FEE", readableName: "Lantern advisory fee", categoryId: "fees" },
  { pattern: "FRESHMART", readableName: "FreshMart", categoryId: "groceries" },
  { pattern: "CORNER BEAN CAFE", readableName: "Corner Bean Cafe", categoryId: "dining" },
  { pattern: "LUNA TAQUERIA", readableName: "Luna Taqueria", categoryId: "dining" },
  { pattern: "QUICKFUEL", readableName: "QuickFuel", categoryId: "transport" },
  { pattern: "SHOPRIVER MKTP", readableName: "ShopRiver", categoryId: "shopping" },
  { pattern: "STREAMFLIX.COM", readableName: "Streamflix", categoryId: "subscriptions" },
  { pattern: "IRONWORKS GYM", readableName: "Ironworks Gym", categoryId: "health" },
  { pattern: "TUNEBOX MUSIC", readableName: "Tunebox Music", categoryId: "subscriptions" },
  { pattern: "CLOUDVAULT ANNUAL PLAN", readableName: "CloudVault annual plan", categoryId: "subscriptions" },
  { pattern: "SKYLARK AIR", readableName: "Skylark Air", categoryId: "travel" },
  { pattern: "GRAND HOTEL", readableName: "Grand Hotel", categoryId: "travel" },
  { pattern: "CINEPLEX 9", readableName: "Cineplex 9", categoryId: "entertainment" },
  { pattern: "PAGE & PRESS BOOKS", readableName: "Page & Press Books", categoryId: "shopping" },
];

const SECURITIES: SeedSecurity[] = [
  { symbol: "LTMX", name: "Lantern Total Market Index", assetClass: "us_equity" },
  { symbol: "LINX", name: "Lantern International Index", assetClass: "intl_equity" },
  { symbol: "LBND", name: "Lantern Bond Index", assetClass: "bonds" },
  { symbol: "CASH", name: "Cash", assetClass: "cash" },
  { symbol: "KTD50", name: "Keystone Target Date 2050", assetClass: "target_date" },
];

const UNMATCHED: { accountId: string; postedOn: IsoDate; amountCents: number; description: string }[] = [
  { accountId: "checking", postedOn: "2026-09-17", amountCents: -4820, description: "CHECKCARD 0917 KLMNO LLC 4471" },
  { accountId: "checking", postedOn: "2026-10-03", amountCents: -2310, description: "POS DEBIT 88213 TERMINAL 22" },
  { accountId: "checking", postedOn: "2026-08-21", amountCents: 25000, description: "MOBILE DEPOSIT REF 55102" },
  { accountId: "card-everyday", postedOn: "2026-11-14", amountCents: -1800, description: "SQ *MRKT STALL 7" },
  { accountId: "card-travel", postedOn: "2026-07-19", amountCents: -350, description: "INTL TXN FEE 0042" },
];

/**
 * Purchases at well-known merchants no seed rule names. The built-in merchant
 * list (src/naming/merchants.ts) names each as a guess, so the demo shows guesses.
 */
const GUESSABLE: { accountId: string; postedOn: IsoDate; amountCents: number; description: string; readableName: string; categoryId: string }[] = [
  { accountId: "card-everyday", postedOn: "2026-10-24", amountCents: -1648, description: "TST* SHAKE SHACK 1123 BROOKLYN NY", readableName: "Shake Shack", categoryId: "dining" },
  { accountId: "card-everyday", postedOn: "2026-11-02", amountCents: -5217, description: "SHELL OIL 57444812210 SPRINGFIELD IL", readableName: "Shell", categoryId: "transport" },
  { accountId: "card-travel", postedOn: "2026-08-12", amountCents: -3499, description: "Withdrawal Debit Card TARGET T-1834 AUSTIN TX", readableName: "Target", categoryId: "shopping" },
  { accountId: "checking", postedOn: "2026-11-09", amountCents: -1999, description: "POS #000000000001 NETFLIX.COM LOS GATOS CA", readableName: "Netflix", categoryId: "subscriptions" },
];

export function generateHousehold(seed: number = DEFAULT_SEED): SyntheticHousehold {
  const rnd = prng(seed);
  const months = monthsBetween(START, AS_OF); // 2025-10 .. 2026-11
  const txs: Omit<SeedTransaction, "externalId" | "balanceCents">[] = [];
  const balancesOut: SeedBalance[] = [];
  const holdingsOut: SeedHolding[] = [];
  const add = (accountId: string, postedOn: IsoDate, amountCents: number, description: string) => {
    if (postedOn > AS_OF) return;
    // The travel card stopped syncing on 2026-11-10: nothing after that arrives.
    if (accountId === "card-travel" && postedOn > TRAVEL_LAST_SYNC) return;
    if (accountId === "retirement" && postedOn > RETIREMENT_LAST_SYNC) return;
    txs.push({ accountId, postedOn, amountCents, description });
  };
  const day = (key: string, d: number) => {
    const [y, m] = key.split("-").map(Number);
    return isoDate(y!, m!, Math.min(d, daysInMonth(y!, m!)));
  };

  // ---- Income, bills and transfers on checking and savings -------------------
  const STREAMFLIX_OLD = 1299;
  const STREAMFLIX_NEW = 1549;
  const STREAMFLIX_CHANGE: IsoDate = "2026-06-14";
  const GYM_LAST: IsoDate = "2026-07-01";
  const CLOUDVAULT = 11900;
  const CLOUDVAULT_DATES: IsoDate[] = ["2025-11-12", "2026-11-12"];
  const CONTRIBUTION = 50000;

  for (const key of months) {
    add("checking", day(key, 1), 315000, "ACME ROBOTICS PAYROLL PPD ID 448812");
    add("checking", day(key, 15), 315000, "ACME ROBOTICS PAYROLL PPD ID 448812");
    add("checking", day(key, 25), 410000, "BRIGHTPATH CLINIC DIR DEP 0091");
    add("checking", day(key, 3), -245000, "HARBOR HOME LOANS MTG PMT 7781");
    add("checking", day(key, 8), -38500, "SUMMIT AUTO FINANCE PMT 2209");
    add("checking", day(key, 9), -14200, "GUARDIAN MUTUAL AUTO INS PREM");
    add("checking", day(key, 12), -rnd.cents(90, 180), "CITY POWER & LIGHT BILLPAY");
    add("checking", day(key, 20), -rnd.cents(40, 70), "AQUA UTILITY DIST WEB PMT");
    // Own-account transfer, checking to savings, same day on both sides.
    add("checking", day(key, 16), -200000, "ONLINE TRANSFER TO SAV XXXX4821");
    add("savings", day(key, 16), 200000, "ONLINE TRANSFER FROM CHK XXXX1180");
    // Investment contribution: leaves checking on the 2nd, arrives at the brokerage on the 3rd.
    add("checking", day(key, 2), -CONTRIBUTION, "LANTERN INVEST ACH CONTRIB");
    add("brokerage", day(key, 3), CONTRIBUTION, "ACH DEPOSIT FROM HARBOR BANK");
    // 401(k) payroll contributions go straight to the retirement account.
    add("retirement", day(key, 28), 60000, "EMPLOYEE 401K CONTRIB");
    add("retirement", day(key, 28), 30000, "EMPLOYER MATCH");
  }
  // A transfer the other way, savings back to checking.
  add("savings", "2026-04-10", -300000, "ONLINE TRANSFER TO CHK XXXX1180");
  add("checking", "2026-04-10", 300000, "ONLINE TRANSFER FROM SAV XXXX4821");

  // Inside the brokerage: quarterly dividends paid as cash, and one yearly fee.
  // Neither is money the household put in. None falls in the flat-price month.
  const DIVIDEND = "DIVIDEND LTMX LANTERN TOTAL MKT";
  const DIVIDENDS: [IsoDate, number][] = [["2026-01-20", 18_420], ["2026-04-20", 19_115], ["2026-07-20", 20_360], ["2026-10-20", 21_075]];
  for (const [d, cents] of DIVIDENDS) add("brokerage", d, cents, DIVIDEND);
  const FEE = { description: "ADVISORY FEE ANNUAL", postedOn: "2026-02-10" as IsoDate, amountCents: -3_500 };
  add("brokerage", FEE.postedOn, FEE.amountCents, FEE.description);

  // ---- Card purchases ---------------------------------------------------------
  for (const key of months) {
    const [y, m] = key.split("-").map(Number);
    const dim = daysInMonth(y!, m!);
    for (let d = rnd.int(1, 4); d <= dim; d += rnd.int(6, 9)) add("card-everyday", day(key, d), -rnd.cents(55, 180), `FRESHMART #0412 ${rnd.pick(["EASTSIDE", "MAIN ST"])}`);
    for (let i = 0; i < rnd.int(4, 6); i++) add("card-everyday", day(key, rnd.int(1, dim)), -rnd.cents(4, 14), "CORNER BEAN CAFE");
    for (let i = 0; i < 2; i++) add("card-everyday", day(key, rnd.int(1, dim)), -rnd.cents(25, 60), "LUNA TAQUERIA 88");
    for (let i = 0; i < 3; i++) add("card-everyday", day(key, rnd.int(1, dim)), -rnd.cents(35, 60), `QUICKFUEL ${rnd.int(1100, 1199)}`);
    for (let i = 0; i < 2; i++) add("card-everyday", day(key, rnd.int(1, dim)), -rnd.cents(15, 120), `SHOPRIVER MKTP*${rnd.int(100000, 999999)}`);
    const sf = day(key, 14);
    add("card-everyday", sf, sf < STREAMFLIX_CHANGE ? -STREAMFLIX_OLD : -STREAMFLIX_NEW, "STREAMFLIX.COM 800-555-0199");
    if (day(key, 1) <= GYM_LAST) add("card-everyday", day(key, 1), -4500, "IRONWORKS GYM MEMBERSHIP");
    add("card-everyday", day(key, 21), -1099, "TUNEBOX MUSIC SUBSCR");
    add("card-everyday", day(key, 17), -8500, "NORTHWIND MOBILE AUTOPAY");

    for (let i = 0; i < 2; i++) add("card-travel", day(key, rnd.int(1, dim)), -rnd.cents(14, 32), "CINEPLEX 9 TICKETS");
    add("card-travel", day(key, rnd.int(1, dim)), -rnd.cents(12, 45), "PAGE & PRESS BOOKS");
    if (rnd.next() < 0.35) {
      add("card-travel", day(key, rnd.int(1, 20)), -rnd.cents(240, 620), "SKYLARK AIR TKT 0167");
      add("card-travel", day(key, rnd.int(1, 20)), -rnd.cents(180, 520), "GRAND HOTEL RESERVATIONS");
    }
  }
  for (const d of CLOUDVAULT_DATES) add("card-everyday", d, -CLOUDVAULT, "CLOUDVAULT ANNUAL PLAN");

  // Refunds: a credit from the merchant, on the card the purchase was made with.
  add("card-everyday", "2026-02-11", -8999, "SHOPRIVER MKTP*REF4410");
  add("card-everyday", "2026-02-19", 8999, "SHOPRIVER MKTP REFUND*REF4410");
  add("card-everyday", "2026-08-06", 4250, "SHOPRIVER MKTP REFUND*REF7720");
  add("card-travel", "2026-05-02", -41800, "SKYLARK AIR TKT 0190");
  add("card-travel", "2026-05-09", 41800, "SKYLARK AIR REFUND TKT 0190");

  for (const u of UNMATCHED) add(u.accountId, u.postedOn, u.amountCents, u.description);
  for (const g of GUESSABLE) add(g.accountId, g.postedOn, g.amountCents, g.description);

  // ---- Card statements and the payments that settle them ----------------------
  // Each card's statement closes on the 25th. The full statement balance is
  // paid from checking a few days later; the card shows the payment a day after.
  const CARDS = [
    { id: "card-everyday", opening: 124000, payDay: 5, out: "HARBOR CARD AUTOPAY PMT", inn: "AUTOPAY PAYMENT - THANK YOU" },
    { id: "card-travel", opening: 38500, payDay: 12, out: "SUMMIT CARD SVCS ONLINE PMT", inn: "ONLINE PAYMENT RECEIVED" },
  ] as const;
  for (const card of CARDS) {
    let statement = card.opening;
    balancesOut.push({ accountId: card.id, asOf: "2025-09-25", balanceCents: card.opening, source: "statement" });
    let cycleStart: IsoDate = "2025-09-26";
    for (const key of months) {
      const payOut = day(key, card.payDay);
      if (statement > 0) {
        add("checking", payOut, -statement, card.out);
        add(card.id, addDays(payOut, 1), statement, card.inn);
      }
      const close = day(key, 25);
      if (close > AS_OF || (card.id === "card-travel" && close > TRAVEL_LAST_SYNC)) break;
      // Owed at close = previous statement - payments + purchases - refunds in the cycle.
      const owedChange = txs
        .filter((t) => t.accountId === card.id && t.postedOn >= cycleStart && t.postedOn <= close)
        .reduce((s, t) => s - t.amountCents, 0);
      statement = statement + owedChange;
      balancesOut.push({ accountId: card.id, asOf: close, balanceCents: statement, source: "statement" });
      cycleStart = addDays(close, 1);
    }
  }

  // ---- Savings interest ---------------------------------------------------------
  // Computed from the running balance, so it is added in order before balances are rolled.
  // (Interest is posted on the last day of each month at 4% a year.)
  const savingsOpening = 1_400_000;
  {
    let bal = savingsOpening;
    for (const key of months) {
      const end = monthEnd(key);
      if (end > AS_OF) break;
      bal += txs.filter((t) => t.accountId === "savings" && t.postedOn.startsWith(key)).reduce((s, t) => s + t.amountCents, 0);
      const interest = Math.round((bal * 0.04) / 12);
      add("savings", end, interest, "INTEREST PAYMENT");
      bal += interest;
    }
  }

  // ---- Running balances on deposit accounts, and their statements --------------
  const ordered = txs
    .map((t, i) => ({ ...t, i }))
    .sort((a, b) => (a.postedOn === b.postedOn ? a.i - b.i : a.postedOn < b.postedOn ? -1 : 1));
  const running = new Map<string, number>([
    ["checking", 820_000],
    ["savings", savingsOpening],
  ]);
  balancesOut.push({ accountId: "checking", asOf: "2025-09-30", balanceCents: 820_000, source: "statement" });
  balancesOut.push({ accountId: "savings", asOf: "2025-09-30", balanceCents: savingsOpening, source: "statement" });
  const counters = new Map<string, number>();
  const transactions: SeedTransaction[] = ordered.map((t) => {
    const n = (counters.get(t.accountId) ?? 0) + 1;
    counters.set(t.accountId, n);
    let balanceCents: number | null = null;
    if (running.has(t.accountId)) {
      balanceCents = running.get(t.accountId)! + t.amountCents;
      running.set(t.accountId, balanceCents);
    }
    return {
      accountId: t.accountId,
      externalId: `${t.accountId}-${String(n).padStart(5, "0")}`,
      postedOn: t.postedOn,
      amountCents: t.amountCents,
      description: t.description,
      balanceCents,
    };
  });
  for (const acct of ["checking", "savings"]) {
    for (const key of months) {
      const end = monthEnd(key);
      const asOf = end > AS_OF ? (acct === "checking" ? AS_OF : addDays(AS_OF, -1)) : end;
      const last = transactions.filter((t) => t.accountId === acct && t.postedOn <= asOf).at(-1);
      if (last?.balanceCents != null) balancesOut.push({ accountId: acct, asOf, balanceCents: last.balanceCents, source: "statement" });
    }
  }

  // ---- Brokerage: whole-share purchases at each valuation date ------------------
  // Contributions arrive as cash. At each month-end valuation the cash buys whole
  // shares at that day's price, so a purchase never changes the account's value
  // and value change = contributions + market change, to the cent.
  const FLAT_MONTH = "2026-03";
  const prices: Record<string, number> = { LTMX: 25_000, LINX: 6_000, LBND: 7_500 };
  const shares: Record<string, number> = { LTMX: 120, LINX: 300, LBND: 200 };
  let cash = 31_240;
  const brokerageValuation = (asOf: IsoDate) => {
    let total = cash;
    for (const s of Object.keys(prices)) {
      const value = shares[s]! * prices[s]!;
      total += value;
      holdingsOut.push({ accountId: "brokerage", asOf, symbol: s, quantity: shares[s]!, priceCents: prices[s]!, valueCents: value });
    }
    holdingsOut.push({ accountId: "brokerage", asOf, symbol: "CASH", quantity: cash / 100, priceCents: 100, valueCents: cash });
    balancesOut.push({ accountId: "brokerage", asOf, balanceCents: total, source: "statement" });
  };
  brokerageValuation("2025-09-30");
  for (const key of months) {
    const asOf = monthEnd(key) > AS_OF ? addDays(AS_OF, -1) : monthEnd(key);
    cash += transactions.filter((t) => t.accountId === "brokerage" && t.postedOn.startsWith(key)).reduce((s, t) => s + t.amountCents, 0);
    if (key !== FLAT_MONTH) {
      for (const s of Object.keys(prices)) {
        const drift = s === "LBND" ? 0.012 : 0.045;
        prices[s] = Math.round(prices[s]! * (1 + (rnd.next() * 2 - 1) * drift + 0.004));
      }
    }
    const targets: [string, number][] = [["LTMX", 0.6], ["LINX", 0.25], ["LBND", 0.15]];
    const budget = cash;
    for (const [s, w] of targets) {
      const n = Math.floor((budget * w) / prices[s]!);
      shares[s]! += n;
      cash -= n * prices[s]!;
    }
    brokerageValuation(asOf);
  }

  // ---- Retirement: quarterly statements only -----------------------------------
  {
    let value = 8_650_000;
    let price = 4_200;
    const push = (asOf: IsoDate) => {
      balancesOut.push({ accountId: "retirement", asOf, balanceCents: value, source: "statement" });
      holdingsOut.push({ accountId: "retirement", asOf, symbol: "KTD50", quantity: Math.round((value / price) * 1000) / 1000, priceCents: price, valueCents: value });
    };
    push("2025-09-30");
    let prev: IsoDate = "2025-09-30";
    for (const q of ["2025-12-31", "2026-03-31", "2026-06-30", "2026-09-30"]) {
      const r = (rnd.next() * 2 - 1) * 0.04 + 0.012;
      const contributions = transactions
        .filter((t) => t.accountId === "retirement" && t.postedOn > prev && t.postedOn <= q)
        .reduce((s, t) => s + t.amountCents, 0);
      value = Math.round(value * (1 + r)) + contributions;
      price = Math.round(price * (1 + r));
      push(q);
      prev = q;
    }
  }

  // ---- Manual entries -----------------------------------------------------------
  const manual: [string, IsoDate, number][] = [
    ["home", "2025-10-01", 54_000_000],
    ["home", "2026-04-15", 55_500_000],
    ["car", "2025-10-01", 2_200_000],
    ["car", "2026-06-02", 1_950_000],
    ["mortgage", "2025-10-01", 41_200_000],
    ["mortgage", "2026-01-05", 40_840_000],
    ["mortgage", "2026-07-03", 40_110_000],
    ["mortgage", "2026-11-03", 39_620_000],
    ["car-loan", "2025-10-01", 1_840_000],
    ["car-loan", "2026-06-02", 1_510_000],
    ["car-loan", "2026-10-01", 1_345_000],
  ];
  for (const [accountId, asOf, balanceCents] of manual) balancesOut.push({ accountId, asOf, balanceCents, source: "manual" });

  // ---- When each account last updated -------------------------------------------
  const lastUpdated: Record<string, string> = {
    checking: `${AS_OF}T06:10:00Z`,
    savings: `${addDays(AS_OF, -1)}T06:12:00Z`,
    "card-everyday": `${AS_OF}T06:11:00Z`,
    "card-travel": `${TRAVEL_LAST_SYNC}T06:09:00Z`,
    brokerage: `${addDays(AS_OF, -1)}T21:30:00Z`,
    retirement: "2026-10-02T14:00:00Z",
  };
  const latestManual = (id: string) => manual.filter(([a]) => a === id).map(([, d]) => d).sort().at(-1)!;
  const accounts: SeedAccount[] = ACCOUNTS.map((a) => ({
    ...a,
    lastUpdatedAt: lastUpdated[a.id] ?? `${latestManual(a.id)}T12:00:00Z`,
  }));

  balancesOut.sort((a, b) => (a.accountId === b.accountId ? (a.asOf < b.asOf ? -1 : 1) : a.accountId < b.accountId ? -1 : 1));

  return {
    seed,
    asOf: AS_OF,
    accounts,
    transactions,
    balances: balancesOut,
    securities: SECURITIES,
    holdings: holdingsOut,
    rules: SEED_RULES,
    facts: {
      flatPriceMonth: FLAT_MONTH,
      monthlyContributionCents: CONTRIBUTION,
      brokerageDividends: { description: DIVIDEND, dates: DIVIDENDS.map(([d]) => d), totalCents: DIVIDENDS.reduce((s, [, c]) => s + c, 0) },
      brokerageFee: FEE,
      priceChange: { description: "STREAMFLIX.COM 800-555-0199", fromCents: STREAMFLIX_OLD, toCents: STREAMFLIX_NEW, firstNewCharge: STREAMFLIX_CHANGE },
      stoppedSubscription: { description: "IRONWORKS GYM MEMBERSHIP", lastCharge: GYM_LAST },
      annualCharge: { description: "CLOUDVAULT ANNUAL PLAN", dates: CLOUDVAULT_DATES, amountCents: CLOUDVAULT },
      staleAccountId: "card-travel",
      unmatchedDescriptions: UNMATCHED.map((u) => u.description),
      guessed: GUESSABLE.map(({ description, readableName, categoryId }) => ({ description, readableName, categoryId })),
    },
  };
}
