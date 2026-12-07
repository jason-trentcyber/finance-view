import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { accounts, balances, bankTransactions, householdMeta } from "@/db/schema";
import { addDays, daysBetween, type IsoDate } from "@/domain/dates";
import { FakeNamingProvider } from "@/naming/provider";
import { seedSynthetic } from "@/synthetic/seed";
import { dateOf, fetchAll, guessType, MAX_WINDOW_DAYS, parseAccessUrl, parseAccounts, parseCents, SimplefinError, syncRange, windows, type Fetch } from "./simplefin";
import { accountId, checkChoices, syncSimplefin, type AccountChoices } from "./simplefin-sync";

// Everything here is invented: the institutions, the accounts, the credential and every transaction.
const USER = "demo-user-7Q";
const PASSWORD = "demo-secret-pw-91xZ";
const ACCESS = parseAccessUrl(`https://${USER}:${PASSWORD}@bridge.example.test/simplefin`);
const TODAY: IsoDate = "2026-06-30";
const unix = (d: IsoDate, hour = 12) => Date.parse(`${d}T00:00:00Z`) / 1000 + hour * 3600;

interface FakeTx {
  id: string;
  on: IsoDate;
  amount: string;
  description: string;
  pending?: boolean;
}

/** A stand-in for the Bridge: it answers one window at a time from invented accounts, and refuses a window that is too long. */
function fakeBridge(accountsIn: { id: string; name: string; conn: string; balance: string; txs: FakeTx[] }[], options: { errlist?: unknown[]; status?: number } = {}) {
  const calls: { url: string; headers: Record<string, string>; from: IsoDate; until: IsoDate }[] = [];
  const fetch: Fetch = async (url, init) => {
    const q = new URL(url).searchParams;
    const from = dateOf(Number(q.get("start-date")));
    const until = dateOf(Number(q.get("end-date")));
    calls.push({ url, headers: init.headers, from, until });
    if (daysBetween(from, until) > MAX_WINDOW_DAYS) return { status: 400, json: async () => ({}) };
    return {
      status: options.status ?? 200,
      json: async () => ({
        errlist: options.errlist ?? [],
        connections: [
          { conn_id: "c1", org_name: "Harbor Bank (invented)" },
          { conn_id: "c2", org_name: "Summit Card Services (invented)" },
        ],
        accounts: accountsIn.map((a) => ({
          id: a.id,
          name: a.name,
          conn_id: a.conn,
          currency: "USD",
          balance: a.balance,
          "balance-date": unix(TODAY),
          transactions: a.txs
            .filter((t) => t.on >= from && t.on < until)
            .map((t) => ({ id: t.id, posted: t.pending ? 0 : unix(t.on), amount: t.amount, description: t.description, pending: t.pending })),
        })),
      }),
    };
  };
  return { fetch, calls };
}

const CHECKING = {
  id: "ACT-checking",
  name: "Everyday Checking",
  conn: "c1",
  balance: "2450.10",
  txs: [
    { id: "t1", on: addDays(TODAY, -360), amount: "-41.27", description: "POS 4471 CORNER GROCER #12" },
    { id: "t2", on: addDays(TODAY, -200), amount: "3100.00", description: "PAYROLL ACME WIDGETS" },
    { id: "t3", on: addDays(TODAY, -3), amount: "-500.00", description: "SUMMIT CARD SVCS ONLINE PMT" },
    { id: "t4", on: TODAY, amount: "-9.5", description: "COFFEE CART" },
    { id: "t5", on: TODAY, amount: "-12.00", description: "HOLD - GAS STATION", pending: true },
  ],
};
const CARD = {
  id: "ACT-card",
  name: "Summit Rewards Visa",
  conn: "c2",
  balance: "-812.44",
  txs: [
    { id: "t1", on: addDays(TODAY, -40), amount: "-812.44", description: "AIRLINE TICKET 0042" },
    { id: "t2", on: addDays(TODAY, -2), amount: "500.00", description: "ONLINE PAYMENT RECEIVED" },
  ],
};
const CHOICES: AccountChoices = {
  "ACT-checking": { name: "Harbor Bank (invented): Everyday Checking", type: "checking" },
  "ACT-card": { name: "Summit Card Services (invented): Summit Rewards Visa", type: "credit_card" },
};

describe("amounts from the Bridge", () => {
  it("become integer cents without floating point", () => {
    expect(parseCents("-41.27")).toBe(-4127);
    expect(parseCents("3100")).toBe(310000);
    expect(parseCents("-9.5")).toBe(-950);
    expect(parseCents("12.3400")).toBe(1234);
    expect(parseCents("0.07")).toBe(7);
    expect(parseCents("-0.00")).toBe(0);
    // Values a float would get wrong by a cent: these are exact because no float is involved.
    expect(parseCents("1.15")).toBe(115);
    expect(parseCents("-1005.01")).toBe(-100501);
  });

  it("refuse a fraction of a cent, a number too large to store, and anything that is not a number", () => {
    expect(() => parseCents("12.345")).toThrow("fraction of a cent");
    expect(() => parseCents("99999999999.00")).toThrow("too large");
    for (const bad of ["", "1,200.00", "12.", ".5", "1e3", "$4", "NaN"]) expect(() => parseCents(bad), bad).toThrow(SimplefinError);
  });
});

describe("the date range a sync asks for", () => {
  it("covers a year in windows of at most 45 days, with no gap and no overlap", () => {
    const range = syncRange(TODAY, null, true);
    const parts = windows(range.from, range.until);
    expect(range).toEqual({ from: addDays(TODAY, -365), until: addDays(TODAY, 1) });
    expect(parts).toHaveLength(9);
    expect(parts[0]!.from).toBe(range.from);
    expect(parts.at(-1)!.until).toBe(range.until);
    parts.forEach((p, i) => {
      expect(daysBetween(p.from, p.until)).toBeGreaterThan(0);
      expect(daysBetween(p.from, p.until)).toBeLessThanOrEqual(MAX_WINDOW_DAYS);
      if (i > 0) expect(p.from).toBe(parts[i - 1]!.until);
    });
  });

  it("is a week before the last sync afterwards, and never more than a year", () => {
    expect(syncRange(TODAY, addDays(TODAY, -1), false)).toEqual({ from: addDays(TODAY, -8), until: addDays(TODAY, 1) });
    expect(syncRange(TODAY, addDays(TODAY, -900), false).from).toBe(addDays(TODAY, -365));
  });
});

describe("reading the Bridge's answer", () => {
  it("fails on a shape it does not recognise instead of guessing", () => {
    expect(() => parseAccounts({})).toThrow("no accounts");
    expect(() => parseAccounts({ accounts: [{ id: "a", name: "n", balance: "1.00" }] })).toThrow("balance date");
    expect(() => parseAccounts({ accounts: [{ id: "a", name: "n", balance: 1, "balance-date": 1 }] })).toThrow("account balance");
  });

  it("guesses an account's type from its name only as a first suggestion", () => {
    expect(guessType("Summit Rewards Visa")).toBe("credit_card");
    expect(guessType("Everyday Checking")).toBe("checking");
    expect(guessType("Rainy Day Savings")).toBe("savings");
    expect(guessType("Home Mortgage")).toBe("mortgage");
    expect(guessType("Rollover IRA")).toBe("retirement");
  });

  it("refuses an accounts file with a type it does not know", () => {
    expect(() => checkChoices({ a: { name: "x", type: "piggy_bank" } })).toThrow("not one of");
    expect(checkChoices({ a: { name: "x", type: "skip" } })).toEqual({ a: { name: "x", type: "skip" } });
  });
});

describe("the credential", () => {
  it("is sent as a header and is in no URL", async () => {
    const bridge = fakeBridge([CHECKING]);
    await fetchAll(ACCESS, syncRange(TODAY, null, true), bridge.fetch);
    expect(bridge.calls).toHaveLength(9);
    for (const c of bridge.calls) {
      expect(c.url.startsWith("https://bridge.example.test/simplefin/accounts?version=2&")).toBe(true);
      expect(c.url).not.toContain(USER);
      expect(c.url).not.toContain(PASSWORD);
      expect(c.headers.Authorization).toBe(`Basic ${Buffer.from(`${USER}:${PASSWORD}`).toString("base64")}`);
    }
  });

  it("is in nothing thrown or logged when a request fails", async () => {
    const logged: string[] = [];
    const spies = (["log", "info", "warn", "error", "debug"] as const).map((m) => vi.spyOn(console, m).mockImplementation((...a) => void logged.push(a.join(" "))));
    const encoded = Buffer.from(`${USER}:${PASSWORD}`).toString("base64");
    const failures: Fetch[] = [
      // A network error whose message repeats the credential, as some HTTP clients' do.
      async () => {
        throw new Error(`connect failed to https://${USER}:${PASSWORD}@bridge.example.test (Authorization: Basic ${encoded})`);
      },
      async () => ({ status: 403, json: async () => ({}) }),
      async () => ({ status: 402, json: async () => ({}) }),
      async () => ({ status: 500, json: async () => ({}) }),
      async () => ({ status: 200, json: async () => ({ accounts: [{ id: PASSWORD }] }) }),
      async () => ({
        status: 200,
        json: async () => {
          throw new Error(`bad json near ${PASSWORD}`);
        },
      }),
    ];
    const messages: string[] = [];
    for (const fetch of failures) {
      const error = await fetchAll(ACCESS, syncRange(TODAY, null, true), fetch).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(SimplefinError);
      messages.push(`${(error as Error).message} ${(error as Error).stack} ${JSON.stringify(error)}`);
    }
    spies.forEach((s) => s.mockRestore());
    for (const text of [...messages, ...logged]) {
      expect(text).not.toContain(USER);
      expect(text).not.toContain(PASSWORD);
      expect(text).not.toContain(encoded);
    }
    expect(messages[1]).toContain("refused the credential");
    expect(messages[2]).toContain("payment is required");
  });

  it("must be an https URL with a user name and password", () => {
    expect(() => parseAccessUrl("not a url")).toThrow(SimplefinError);
    expect(() => parseAccessUrl("http://u:p@bridge.example.test/simplefin")).toThrow("https");
    expect(() => parseAccessUrl("https://bridge.example.test/simplefin")).toThrow("no user name");
  });
});

describe("a sync into the database", () => {
  let h: DbHandle;
  const provider = new FakeNamingProvider();
  const run = (bridge: { fetch: Fetch }, choices: AccountChoices = CHOICES, today: IsoDate = TODAY) =>
    syncSimplefin(h.db, { access: ACCESS, choices, fetch: bridge.fetch, provider, today });
  const rows = () => h.db.select().from(bankTransactions).orderBy(bankTransactions.accountId, bankTransactions.postedOn, bankTransactions.externalId);

  beforeEach(async () => {
    h = await openTestDb();
  });
  afterEach(async () => {
    await h.close();
  });

  it("imports nothing until a person has said what each account is", async () => {
    const result = await run(fakeBridge([CHECKING, CARD]), { "ACT-checking": CHOICES["ACT-checking"]! });
    expect(result).toMatchObject({ status: "needs-account-types", missing: { "ACT-card": { type: "credit_card" } } });
    expect(await rows()).toHaveLength(0);
    expect(await h.db.select().from(accounts)).toHaveLength(0);
  });

  it("stores the bank's text, amount and date as received, a year back, and skips what has not posted", async () => {
    const bridge = fakeBridge([CHECKING, CARD]);
    const result = await run(bridge);
    expect(result).toMatchObject({ status: "synced", requests: 9, accounts: 2, inserted: 6, skipped: 0, errors: [], from: addDays(TODAY, -365) });
    const stored = await rows();
    expect(stored.map((r) => [r.accountId, r.externalId, r.postedOn, r.amountCents, r.originalDescription, r.originalBalanceCents])).toEqual([
      [accountId("ACT-card"), "t1", addDays(TODAY, -40), -81244, "AIRLINE TICKET 0042", null],
      [accountId("ACT-card"), "t2", addDays(TODAY, -2), 50000, "ONLINE PAYMENT RECEIVED", null],
      [accountId("ACT-checking"), "t1", addDays(TODAY, -360), -4127, "POS 4471 CORNER GROCER #12", null],
      [accountId("ACT-checking"), "t2", addDays(TODAY, -200), 310000, "PAYROLL ACME WIDGETS", null],
      [accountId("ACT-checking"), "t3", addDays(TODAY, -3), -50000, "SUMMIT CARD SVCS ONLINE PMT", null],
      [accountId("ACT-checking"), "t4", TODAY, -950, "COFFEE CART", null],
    ]);
  });

  it("records a card's debt as a positive amount owed and a checking balance as it is", async () => {
    await run(fakeBridge([CHECKING, CARD]));
    const accountRows = await h.db.select().from(accounts).orderBy(accounts.id);
    expect(accountRows.map((a) => [a.id, a.institution, a.type, a.class, a.source])).toEqual([
      [accountId("ACT-card"), "Summit Card Services (invented)", "credit_card", "liability", "synced"],
      [accountId("ACT-checking"), "Harbor Bank (invented)", "checking", "asset", "synced"],
    ]);
    const balanceRows = await h.db.select().from(balances).orderBy(balances.accountId);
    expect(balanceRows.map((b) => [b.accountId, b.asOf, b.balanceCents])).toEqual([
      [accountId("ACT-card"), TODAY, 81244],
      [accountId("ACT-checking"), TODAY, 245010],
    ]);
  });

  it("changes nothing when the same transactions arrive again, and then asks only for the recent days", async () => {
    await run(fakeBridge([CHECKING, CARD]));
    const before = await rows();
    const bridge = fakeBridge([CHECKING, CARD]);
    const again = await run(bridge, CHOICES, addDays(TODAY, 1));
    expect(again).toMatchObject({ status: "synced", requests: 1, inserted: 0, skipped: 3 });
    expect(bridge.calls.map((c) => [c.from, c.until])).toEqual([[addDays(TODAY, -7), addDays(TODAY, 2)]]);
    expect(await rows()).toEqual(before);
  });

  it("asks for a year again when an account is added later", async () => {
    await run(fakeBridge([CHECKING]), { "ACT-checking": CHOICES["ACT-checking"]! });
    const bridge = fakeBridge([CHECKING, CARD]);
    const result = await run(bridge, CHOICES, addDays(TODAY, 1));
    expect(result).toMatchObject({ status: "synced", requests: 9, inserted: 2 });
  });

  it("leaves out an account marked skip", async () => {
    const result = await run(fakeBridge([CHECKING, CARD]), { ...CHOICES, "ACT-card": { name: "x", type: "skip" } });
    expect(result).toMatchObject({ status: "synced", accounts: 1, skippedAccounts: 1, inserted: 4 });
    expect((await h.db.select().from(accounts)).map((a) => a.id)).toEqual([accountId("ACT-checking")]);
  });

  it("says which accounts came back with less than the year asked for", async () => {
    const result = await run(fakeBridge([CHECKING, CARD]));
    expect(result.status === "synced" && result.shortHistory).toEqual([{ account: accountId("ACT-card"), from: addDays(TODAY, -40) }]);
  });

  it("imports nothing when a request fails part-way through the year", async () => {
    const good = fakeBridge([CHECKING, CARD]);
    let n = 0;
    const failing: Fetch = async (url, init) => (++n === 4 ? { status: 500, json: async () => ({}) } : good.fetch(url, init));
    await expect(run({ fetch: failing })).rejects.toThrow("answered 500");
    expect(await rows()).toHaveLength(0);
    expect(await h.db.select().from(accounts)).toHaveLength(0);
    expect(await h.db.select().from(householdMeta)).toHaveLength(0);
  });

  it("reports a problem the Bridge names and asks for the same days again next time", async () => {
    const first = await run(fakeBridge([CHECKING, CARD]));
    expect(first.status).toBe("synced");
    const troubled = fakeBridge([CHECKING, CARD], { errlist: [{ code: "con.auth", msg: "Summit Card Services (invented) needs you to sign in again" }] });
    const second = await run(troubled, CHOICES, addDays(TODAY, 10));
    expect(second).toMatchObject({ status: "synced", errors: ["Summit Card Services (invented) needs you to sign in again"] });
    const [marker] = await h.db.select().from(householdMeta).where(eq(householdMeta.key, "simplefin_synced_through"));
    expect(marker?.value).toBe(TODAY);
    const third = fakeBridge([CHECKING, CARD]);
    await run(third, CHOICES, addDays(TODAY, 11));
    expect(third.calls[0]!.from).toBe(addDays(TODAY, -7));
  });

  it("refuses the synthetic household's database", async () => {
    await seedSynthetic(h.db, { provider });
    const bridge = fakeBridge([CHECKING]);
    await expect(run(bridge)).rejects.toThrow("synthetic household");
    expect(bridge.calls).toHaveLength(0);
  });

  it("keeps asking for an added account's year until a sync comes back with no problem", async () => {
    await run(fakeBridge([CHECKING]), { "ACT-checking": CHOICES["ACT-checking"]! });
    // The card is added, and its first sync comes back with a problem and none of its history.
    const troubled = fakeBridge([CHECKING, { ...CARD, txs: [] }], { errlist: ["Summit Card Services (invented) needs you to sign in again"] });
    const first = await run(troubled, CHOICES, addDays(TODAY, 1));
    expect(first).toMatchObject({ status: "synced", requests: 9, inserted: 0 });
    expect((await h.db.select().from(accounts)).map((a) => a.id)).toContain(accountId("ACT-card"));
    // The card is known now, but its year is still owed.
    const healthy = fakeBridge([CHECKING, CARD]);
    const second = await run(healthy, CHOICES, addDays(TODAY, 2));
    expect(second).toMatchObject({ status: "synced", requests: 9, inserted: 2, errors: [] });
    expect(healthy.calls[0]!.from).toBe(addDays(TODAY, 2 - 365));
    // Once it has come back clean, only the recent days are asked for.
    const third = fakeBridge([CHECKING, CARD]);
    expect(await run(third, CHOICES, addDays(TODAY, 3))).toMatchObject({ requests: 1, inserted: 0 });
  });
  it("asks for the whole year again when a person says so, and only adds what is missing", async () => {
    // The first sync missed one of the checking account's transactions.
    await run(fakeBridge([{ ...CHECKING, txs: CHECKING.txs.slice(1) }, CARD]));
    const before = await rows();
    const usual = fakeBridge([CHECKING, CARD]);
    expect(await run(usual, CHOICES, addDays(TODAY, 1))).toMatchObject({ requests: 1 });

    const bridge = fakeBridge([CHECKING, CARD]);
    const again = await syncSimplefin(h.db, { access: ACCESS, choices: CHOICES, fetch: bridge.fetch, provider, today: addDays(TODAY, 1), wholeYear: true });
    expect(again).toMatchObject({ status: "synced", requests: 9, errors: [], inserted: 1 });
    expect(bridge.calls[0]!.from).toBe(addDays(TODAY, 1 - 365));
    const after = await rows();
    expect(after.length).toBe(before.length + 1);
    expect(after.filter((r) => before.some((b) => b.id === r.id))).toEqual(before);
    // The year was a one-off: the next sync asks for the recent days.
    expect(await run(fakeBridge([CHECKING, CARD]), CHOICES, addDays(TODAY, 2))).toMatchObject({ requests: 1, inserted: 0 });
  });

  it("leaves the days a statement file supplied alone, and brings everything after them", async () => {
    await run(fakeBridge([{ ...CHECKING, txs: [] }, CARD]));
    // The checking account's history through three days ago came from the bank's file.
    await h.db.update(accounts).set({ historyThrough: addDays(TODAY, -3) }).where(eq(accounts.id, accountId("ACT-checking")));
    const result = await syncSimplefin(h.db, { access: ACCESS, choices: CHOICES, fetch: fakeBridge([CHECKING, CARD]).fetch, provider, today: TODAY, wholeYear: true });
    expect(result).toMatchObject({ status: "synced", inserted: 1 });
    // Only the checking transaction dated after that day arrives; the card, which has no such day, is whole.
    expect((await rows()).map((r) => `${r.accountId} ${r.externalId}`)).toEqual([`${accountId("ACT-card")} t1`, `${accountId("ACT-card")} t2`, `${accountId("ACT-checking")} t4`]);
    // The day survives the sync that follows.
    expect((await h.db.select().from(accounts).where(eq(accounts.id, accountId("ACT-checking"))))[0]!.historyThrough).toBe(addDays(TODAY, -3));
  });

  it("refuses an answer with no accounts once accounts are here, and asks for the same days next time", async () => {
    await run(fakeBridge([CHECKING, CARD]));
    const before = await rows();
    await expect(run(fakeBridge([]), CHOICES, addDays(TODAY, 3))).rejects.toThrow("SimpleFIN returned no accounts at all");
    expect(await rows()).toEqual(before);
    // The marker did not move: the next sync starts a week before the first one, not a week before the empty one.
    const next = fakeBridge([CHECKING, CARD]);
    await run(next, CHOICES, addDays(TODAY, 4));
    expect(next.calls[0]!.from).toBe(addDays(TODAY, -7));
  });
});

describe("an account in the accounts file that the Bridge does not return", () => {
  let h: DbHandle;
  const provider = new FakeNamingProvider();
  const run = (bridge: { fetch: Fetch }, choices: AccountChoices, today: IsoDate) => syncSimplefin(h.db, { access: ACCESS, choices, fetch: bridge.fetch, provider, today });
  const yearAskedFor = (bridge: { calls: { from: IsoDate }[] }, today: IsoDate) => bridge.calls.some((c) => c.from === addDays(today, -365));
  // Invented: an account that is in the file and that the Bridge has stopped returning, and one added to the file later.
  const SAVINGS = { id: "ACT-savings", name: "Rainy Day Savings", conn: "c1", balance: "900.00", txs: [{ id: "s1", on: addDays(TODAY, -300), amount: "900.00", description: "OPENING DEPOSIT" }] };
  const WITH_CARD: AccountChoices = CHOICES;
  const WITH_SAVINGS: AccountChoices = { ...CHOICES, "ACT-savings": { name: "Harbor Bank (invented): Rainy Day Savings", type: "savings" } };

  beforeEach(async () => {
    h = await openTestDb();
  });
  afterEach(async () => {
    await h.close();
  });

  it("check 1: is asked a year for once, and later syncs make one request", async () => {
    const first = fakeBridge([CHECKING]);
    await run(first, WITH_CARD, TODAY);
    expect(yearAskedFor(first, TODAY)).toBe(true);
    const second = fakeBridge([CHECKING]);
    expect(await run(second, WITH_CARD, addDays(TODAY, 1))).toMatchObject({ status: "synced", requests: 1 });
    expect(second.calls).toHaveLength(1);
  });

  it("check 2: does not stop a new account's year from being asked for", async () => {
    await run(fakeBridge([CHECKING]), WITH_CARD, TODAY);
    await run(fakeBridge([CHECKING]), WITH_CARD, addDays(TODAY, 1));
    const bridge = fakeBridge([CHECKING, SAVINGS]);
    const result = await run(bridge, WITH_SAVINGS, addDays(TODAY, 2));
    expect(yearAskedFor(bridge, addDays(TODAY, 2))).toBe(true);
    expect(result).toMatchObject({ status: "synced", inserted: 1, notReturned: [accountId("ACT-card")] });
  });

  it("check 3: has its year asked for when it comes back, once", async () => {
    await run(fakeBridge([CHECKING]), WITH_CARD, TODAY);
    await run(fakeBridge([CHECKING]), WITH_CARD, addDays(TODAY, 1));
    const back = fakeBridge([CHECKING, CARD]);
    const result = await run(back, WITH_CARD, addDays(TODAY, 2));
    expect(yearAskedFor(back, addDays(TODAY, 2))).toBe(true);
    // The card's whole history arrives, the 40-day-old purchase included.
    expect(result).toMatchObject({ status: "synced", inserted: 2, notReturned: [] });
    const after = fakeBridge([CHECKING, CARD]);
    expect(await run(after, WITH_CARD, addDays(TODAY, 3))).toMatchObject({ status: "synced", requests: 1 });
    expect(after.calls).toHaveLength(1);
  });

  it("check 4: is not remembered from a year that came back with a problem", async () => {
    await run(fakeBridge([CHECKING], { errlist: ["Summit Card Services (invented) needs you to sign in again"] }), WITH_CARD, TODAY);
    const next = fakeBridge([CHECKING]);
    await run(next, WITH_CARD, addDays(TODAY, 1));
    expect(yearAskedFor(next, addDays(TODAY, 1))).toBe(true);
  });

  it("check 5: is named in the result", async () => {
    const result = await run(fakeBridge([CHECKING]), WITH_CARD, TODAY);
    expect(result.status === "synced" && result.notReturned).toEqual([accountId("ACT-card")]);
  });
});
