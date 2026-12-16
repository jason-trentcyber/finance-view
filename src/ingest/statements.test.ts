import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { accounts, annotations, balances, bankTransactions, budgets, dashboardSettings, householdMeta, rules } from "@/db/schema";
import { FakeNamingProvider } from "@/naming/provider";
import { seedSynthetic } from "@/synthetic/seed";
import { ingest } from "./ingest";
import type { OfxStatement } from "./ofx";
import { SYNCED_THROUGH } from "./simplefin-sync";
import { pairUp, planRebuild, readStatementFiles, rebuild, type StatementFile } from "./statements";

// Everything here is invented: the institutions, the accounts and every transaction.
const d = (postedOn: string, amountCents: number) => ({ postedOn, amountCents });

describe("recognising the same payment in a file and in synced history", () => {
  it("pairs the same amount on the same day, or a day apart, one to one", () => {
    const file = [d("2026-06-01", -700_00), d("2026-06-03", -142), d("2026-06-04", -142), d("2026-06-10", -500)];
    const synced = [d("2026-06-04", -142), d("2026-06-02", -700_00), d("2026-06-03", -142), d("2026-06-12", -500), d("2026-06-01", 700_00)];
    // The two equal charges on neighbouring days each find their own day; two days apart, or the opposite sign, is not the same payment.
    expect([...pairUp(file, synced)].sort()).toEqual([[0, 1], [1, 2], [2, 0]]);
  });

  it("never pairs one synced record with two file records", () => {
    const pairs = pairUp([d("2026-06-03", -142), d("2026-06-04", -142), d("2026-06-05", -142)], [d("2026-06-04", -142)]);
    expect([...pairs]).toEqual([[1, 0]]);
  });
});

describe("reading a statements folder", () => {
  const ofx = (charset: string, fitId: string) =>
    Buffer.from(
      `OFXHEADER:100\nDATA:OFXSGML\nVERSION:102\nENCODING:USASCII\nCHARSET:${charset}\n\n<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><BANKACCTFROM><ACCTID>000111-S0009\n` +
        `<BANKTRANLIST><STMTTRN><DTPOSTED>20260503<TRNAMT>-4.50<FITID>${fitId}<NAME>INVENTED CAFE</STMTTRN></BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>\n`,
      "ascii",
    );

  it("refuses a file declaring an encoding it does not know, by name, and reads the rest of the folder as before", () => {
    const folder = [
      { name: "a-checking.ofx", bytes: ofx("1252", "a1") },
      { name: "b-shift-jis.QFX", bytes: ofx("932", "b1") },
      { name: "c-card.qbo", bytes: ofx("NONE", "c1") },
    ];
    const { files, unread } = readStatementFiles(folder);
    expect(unread).toEqual(['b-shift-jis.QFX: The file declares the character set "932", which this does not read.']);
    expect(files.map((f) => [f.name, f.statement.transactions.map((t) => t.fitId)])).toEqual([
      ["a-checking.ofx", ["a1"]],
      ["c-card.qbo", ["c1"]],
    ]);
    // The others read exactly as they do with the refused file out of the folder.
    expect(files).toEqual(readStatementFiles([folder[0]!, folder[2]!]).files);
  });

  it("reports a file that is not OFX, QFX or QBO without reading it", () => {
    expect(readStatementFiles([{ name: "export.csv", bytes: Buffer.from("date,amount\n") }]).unread).toEqual(["export.csv: not an OFX, QFX or QBO file"]);
  });
});

const statement = (rows: [fitId: string, postedOn: string, amountCents: number, description?: string][], accountNumber = "000111-S0009"): OfxStatement => ({
  accountNumber,
  transactions: rows.map(([fitId, postedOn, amountCents, description]) => ({ fitId, postedOn, amountCents, description: description ?? `FILE ${fitId}` })),
});

describe("rebuilding history from statement files", () => {
  let old: DbHandle;
  let fresh: DbHandle;
  const provider = new FakeNamingProvider();
  const CHECKING = "simplefin:checking";
  const CARD = "simplefin:card";
  const SAVINGS = "simplefin:savings";
  const synced = (accountId: string, externalId: string, postedOn: string, amountCents: number, description = `SYNCED ${externalId}`) => ({ accountId, externalId, postedOn, amountCents, description, balanceCents: null });
  const stored = async (h: DbHandle, accountId: string) =>
    (await h.db.select().from(bankTransactions).where(eq(bankTransactions.accountId, accountId)).orderBy(bankTransactions.postedOn, bankTransactions.externalId)).map((r) => `${r.postedOn} ${r.amountCents} ${r.externalId}`);

  // The checking account as the bank's file has it. The sync holds it from 20 June; it was last synced on 30 June, so the files' day is 27 June.
  const CHECKING_FILE: StatementFile = {
    name: "checking.ofx",
    statement: statement([
      ["f-rent-may", "2026-05-02", -700_00, "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS"],
      ["f-pay", "2026-05-20", 2305_43],
      ["f-rent-jun", "2026-06-02", -700_00, "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS"],
      ["f-a", "2026-06-21", -1_42],
      ["f-b", "2026-06-22", -1_42],
      ["f-c", "2026-06-25", -44_27],
      ["f-edge-file-first", "2026-06-27", -30_00], // synced a day later, on the sync's side
      ["f-edge-sync-first", "2026-06-28", -60_00], // synced a day earlier, on the files' side
      ["f-d", "2026-06-29", -9_50],
      ["f-not-synced-yet", "2026-06-30", -12_00],
    ]),
  };

  beforeEach(async () => {
    old = await openTestDb();
    fresh = await openTestDb();
    const base = { institution: "Harbor Bank (invented)", class: "asset" as const, source: "synced" as const, lastUpdatedAt: new Date("2026-06-30T00:00:00Z") };
    await old.db.insert(accounts).values([
      { ...base, id: CHECKING, name: "Checking (invented)", type: "checking", sortOrder: 1 },
      { ...base, id: CARD, name: "Card (invented)", type: "credit_card", class: "liability", sortOrder: 2 },
      { ...base, id: SAVINGS, name: "Savings (invented)", type: "savings", sortOrder: 3 },
    ]);
    await old.db.insert(householdMeta).values({ key: SYNCED_THROUGH, value: "2026-06-30" });
    await old.db.insert(balances).values({ accountId: CHECKING, asOf: "2026-06-30", balanceCents: 2450_10, source: "statement" });
    await old.db.insert(dashboardSettings).values({ id: 1, widgets: [], filter: { notInNetWorth: [SAVINGS] } });
    await old.db.insert(budgets).values({ categoryId: "groceries", monthlyCents: 412_00 });
    await old.db.insert(rules).values({ pattern: "ACH INVENTED LANDLORD", match: "contains", readableName: "Rent", categoryId: "home", origin: "user", amountCents: -700_00 });
    await ingest(
      old.db,
      {
        transactions: [
          synced(CHECKING, "s-a", "2026-06-21", -1_42),
          synced(CHECKING, "s-b", "2026-06-22", -1_42),
          synced(CHECKING, "s-c", "2026-06-25", -44_27),
          synced(CHECKING, "s-only-in-sync", "2026-06-26", -5_00),
          synced(CHECKING, "s-edge-sync-first", "2026-06-27", -60_00),
          synced(CHECKING, "s-edge-file-first", "2026-06-28", -30_00),
          synced(CHECKING, "s-d", "2026-06-29", -9_50),
          synced(CARD, "s-card-1", "2026-06-21", -1_42),
          synced(CARD, "s-card-2", "2026-06-24", -80_00),
          synced(SAVINGS, "s-sav-1", "2026-06-10", 15),
        ],
      },
      provider,
    );
  });
  afterEach(async () => {
    await old.close();
    await fresh.close();
  });

  it("finds each file's account from the transactions they share, and leaves a file it cannot place without one", async () => {
    const cardFile: StatementFile = { name: "card.qfx", statement: statement([["c1", "2026-06-21", -1_42], ["c2", "2026-06-24", -80_00], ["c0", "2026-04-01", -15_00]]) };
    const stray: StatementFile = { name: "stray.ofx", statement: statement([["x1", "2026-03-01", -1_00]]) };
    const plan = await planRebuild(old.db, [CHECKING_FILE, cardFile, stray]);
    expect(plan.files.map((f) => [f.name, f.accountId, f.shared])).toEqual([
      ["checking.ofx", CHECKING, 6],
      // Two shared transactions is not enough to be sure.
      ["card.qfx", null, 0],
      ["stray.ofx", null, 0],
    ]);
    expect(plan.files[0]).toMatchObject({ transactions: 10, from: "2026-05-02", to: "2026-06-30", ending: "0009" });
    await expect(rebuild(old.db, fresh.db, plan, provider)).rejects.toThrow("A file has no account yet");
    expect(await fresh.db.select().from(accounts)).toEqual([]);

    // A person can say which account a file is for.
    const told = await planRebuild(old.db, [CHECKING_FILE, cardFile], { "card.qfx": CARD });
    expect(told.files[1]).toMatchObject({ accountId: CARD, shared: 2 });
    await expect(planRebuild(old.db, [cardFile], { "card.qfx": "nope" })).rejects.toThrow("an account id that is not here");
    await expect(planRebuild(old.db, [cardFile], { "other.qfx": CARD })).rejects.toThrow("no file has that name");
  });

  it("takes history from the file up to the day and from the sync after it, with every payment once", async () => {
    const plan = await planRebuild(old.db, [CHECKING_FILE]);
    expect(plan.accounts).toEqual([{ accountId: CHECKING, files: ["checking.ofx"], through: "2026-06-27", fromFiles: 7, from: "2026-05-02", fromSync: 2, onlyInSync: 1, onlyInFiles: 1 }]);
    expect(plan.untouched).toEqual([{ accountId: CARD, transactions: 2 }, { accountId: SAVINGS, transactions: 1 }]);

    expect(await rebuild(old.db, fresh.db, plan, provider)).toMatchObject({ inserted: 12, skipped: 0, named: 2 });
    expect(await stored(fresh, CHECKING)).toEqual([
      "2026-05-02 -70000 ofx:f-rent-may",
      "2026-05-20 230543 ofx:f-pay",
      "2026-06-02 -70000 ofx:f-rent-jun",
      "2026-06-21 -142 ofx:f-a",
      "2026-06-22 -142 ofx:f-b",
      "2026-06-25 -4427 ofx:f-c",
      // Dated the 28th by the bank and the 27th by the sync: the sync's record goes, so the file's is kept.
      "2026-06-28 -6000 ofx:f-edge-sync-first",
      // Dated the 27th by the bank and the 28th by the sync: the sync's record stays, the file's is left out.
      "2026-06-28 -3000 s-edge-file-first",
      "2026-06-29 -950 s-d",
      // Not here: s-only-in-sync (the 26th, in no file) and f-not-synced-yet (the 30th, which the sync will bring).
    ]);
    expect(await stored(fresh, CARD)).toEqual(["2026-06-21 -142 s-card-1", "2026-06-24 -8000 s-card-2"]);
    expect(await stored(fresh, SAVINGS)).toEqual(["2026-06-10 15 s-sav-1"]);
    // The database it was read from is exactly as it was.
    expect((await stored(old, CHECKING)).length).toBe(7);
  });

  it("carries over what a person set up, and names the history by their rules", async () => {
    await rebuild(old.db, fresh.db, await planRebuild(old.db, [CHECKING_FILE]), provider);
    const acct = await fresh.db.select({ id: accounts.id, type: accounts.type, through: accounts.historyThrough }).from(accounts).orderBy(accounts.sortOrder);
    expect(acct).toEqual([
      { id: CHECKING, type: "checking", through: "2026-06-27" },
      { id: CARD, type: "credit_card", through: null },
      { id: SAVINGS, type: "savings", through: null },
    ]);
    expect(await fresh.db.select({ pattern: rules.pattern, amountCents: rules.amountCents, origin: rules.origin }).from(rules)).toEqual([{ pattern: "ACH INVENTED LANDLORD", amountCents: -700_00, origin: "user" }]);
    expect((await fresh.db.select().from(dashboardSettings))[0]!.filter).toEqual({ notInNetWorth: [SAVINGS] });
    expect(await fresh.db.select({ categoryId: budgets.categoryId, monthlyCents: budgets.monthlyCents }).from(budgets)).toEqual([{ categoryId: "groceries", monthlyCents: 412_00 }]);
    expect(await fresh.db.select({ key: householdMeta.key, value: householdMeta.value }).from(householdMeta)).toEqual([{ key: SYNCED_THROUGH, value: "2026-06-30" }]);
    expect(await fresh.db.select({ accountId: balances.accountId, balanceCents: balances.balanceCents }).from(balances)).toEqual([{ accountId: CHECKING, balanceCents: 2450_10 }]);
    const rent = await fresh.db
      .select({ postedOn: bankTransactions.postedOn, name: annotations.readableName, categoryId: annotations.categoryId })
      .from(annotations)
      .innerJoin(bankTransactions, eq(bankTransactions.id, annotations.transactionId))
      .where(eq(annotations.status, "rule"))
      .orderBy(bankTransactions.postedOn);
    expect(rent).toEqual([
      { postedOn: "2026-05-02", name: "Rent", categoryId: "home" },
      { postedOn: "2026-06-02", name: "Rent", categoryId: "home" },
    ]);
  });

  it("treats several files for one account as one history", async () => {
    const early: StatementFile = { name: "jan-may.ofx", statement: statement([["f-old", "2026-01-15", -20_00], ["f-rent-may", "2026-05-02", -700_00], ["f-pay", "2026-05-20", 2305_43]]) };
    const plan = await planRebuild(old.db, [early, CHECKING_FILE], { "jan-may.ofx": CHECKING });
    expect(plan.accounts[0]).toMatchObject({ files: ["jan-may.ofx", "checking.ofx"], through: "2026-06-27", fromFiles: 8, from: "2026-01-15" });
    await rebuild(old.db, fresh.db, plan, provider);
    expect((await stored(fresh, CHECKING)).filter((r) => r.includes("f-rent-may") || r.includes("f-pay"))).toHaveLength(2);
  });

  it("takes a purchase once when one download holds it alone and a later one holds it with a fee under the same id", async () => {
    const before: StatementFile = { name: "before-fee.ofx", statement: statement([["f-trip", "2026-05-11", -120_00], ["f-rent-may", "2026-05-02", -700_00]]) };
    const after: StatementFile = { name: "after-fee.ofx", statement: statement([["f-trip", "2026-05-11", -120_00], ["f-trip", "2026-05-11", -3_60]]) };
    const trip = async (files: StatementFile[]) => {
      const into = await openTestDb();
      await rebuild(old.db, into.db, await planRebuild(old.db, files, Object.fromEntries(files.filter((f) => f !== CHECKING_FILE).map((f) => [f.name, CHECKING]))), provider);
      return (await stored(into, CHECKING)).filter((r) => r.includes("f-trip"));
    };
    const both = ["2026-05-11 -12000 ofx:f-trip~-12000", "2026-05-11 -360 ofx:f-trip~-360"];
    expect(await trip([before, after, CHECKING_FILE])).toEqual(both);
    expect(await trip([after, before, CHECKING_FILE])).toEqual(both);
    // Without the download that holds the fee, the purchase is under the bank's id as written.
    expect(await trip([before, CHECKING_FILE])).toEqual(["2026-05-11 -12000 ofx:f-trip"]);
  });

  it("uses the file's last day when it ends before the last sync settled", async () => {
    const cardFile: StatementFile = { name: "card.qfx", statement: statement([["c0", "2026-05-20", -2305_43], ["c1", "2026-06-21", -1_42]]) };
    const plan = await planRebuild(old.db, [CHECKING_FILE, cardFile], { "card.qfx": CARD });
    expect(plan.accounts[1]).toMatchObject({ accountId: CARD, through: "2026-06-21", fromFiles: 2, fromSync: 1, onlyInSync: 0, onlyInFiles: 0 });
    await rebuild(old.db, fresh.db, plan, provider);
    expect(await stored(fresh, CARD)).toEqual(["2026-05-20 -230543 ofx:c0", "2026-06-21 -142 ofx:c1", "2026-06-24 -8000 s-card-2"]);
  });

  describe("a file whose amounts have the opposite sign to the sync's", () => {
    // Some banks write a card's purchases as money in and its payments as money out.
    beforeEach(async () => {
      await ingest(old.db, { transactions: [synced(CARD, "s-card-3", "2026-06-25", -23_10), synced(CARD, "s-card-pay", "2026-06-26", 500_00)] }, provider);
    });
    const REVERSED_CARD: StatementFile = {
      name: "card-reversed.qfx",
      statement: statement(
        [
          ["r1", "2026-06-21", 1_42],
          ["r2", "2026-06-24", 80_00],
          ["r3", "2026-06-25", 23_10],
          ["r-pay", "2026-06-26", -500_00],
        ],
        "4000-0000-0000-0042",
      ),
    };

    it("1. is not placed, and the plan names the account it matches reversed", async () => {
      const plan = await planRebuild(old.db, [CHECKING_FILE, REVERSED_CARD]);
      expect(plan.files[1]).toMatchObject({ name: "card-reversed.qfx", accountId: null, shared: 0, reversed: { accountId: CARD, shared: 4 } });
      expect(plan.files[0]).toMatchObject({ accountId: CHECKING, reversed: null });
      expect(plan.accounts.map((a) => a.accountId)).toEqual([CHECKING]);
      await expect(rebuild(old.db, fresh.db, plan, provider)).rejects.toThrow("A file has no account yet");
    });

    it("2. cannot be forced onto that account with --map; a file that is not reversed still can", async () => {
      await expect(planRebuild(old.db, [REVERSED_CARD], { "card-reversed.qfx": CARD })).rejects.toThrow("matches that account only with every amount's sign turned");
      const cardFile: StatementFile = { name: "card.qfx", statement: statement([["c1", "2026-06-21", -1_42], ["c2", "2026-06-24", -80_00], ["c0", "2026-04-01", -15_00]]) };
      const told = await planRebuild(old.db, [cardFile], { "card.qfx": CARD });
      expect(told.files[0]).toMatchObject({ accountId: CARD, shared: 2, reversed: null });
    });

    it("3. is not what a correct file with charges and their refunds is called", async () => {
      await ingest(
        old.db,
        {
          transactions: [
            synced(CHECKING, "s-charge-1", "2026-06-23", -25_00),
            synced(CHECKING, "s-refund-1", "2026-06-24", 25_00),
            synced(CHECKING, "s-charge-2", "2026-06-10", -61_99),
            synced(CHECKING, "s-refund-2", "2026-06-11", 61_99),
            synced(CHECKING, "s-charge-3", "2026-06-14", -9_99),
            synced(CHECKING, "s-refund-3", "2026-06-15", 9_99),
          ],
        },
        provider,
      );
      const ordinary = [["f-a", "2026-06-21", -1_42], ["f-b", "2026-06-22", -1_42], ["f-c", "2026-06-25", -44_27]] as [string, string, number][];
      // A charge and its refund the next day: as written two shared, turned round two more.
      const one: StatementFile = { name: "one-refund.ofx", statement: statement([...ordinary, ["f-charge-1", "2026-06-23", -25_00], ["f-refund-1", "2026-06-24", 25_00]]) };
      // Three such pairs: turned round, enough to place the file on its own; as written, far more.
      const three: StatementFile = {
        name: "three-refunds.ofx",
        statement: statement([...ordinary, ["f-charge-1", "2026-06-23", -25_00], ["f-refund-1", "2026-06-24", 25_00], ["f-charge-2", "2026-06-10", -61_99], ["f-refund-2", "2026-06-11", 61_99], ["f-charge-3", "2026-06-14", -9_99], ["f-refund-3", "2026-06-15", 9_99]]),
      };
      const plan = await planRebuild(old.db, [one, three]);
      expect(plan.files.map((f) => [f.name, f.accountId, f.shared, f.reversed])).toEqual([
        ["one-refund.ofx", CHECKING, 5, null],
        ["three-refunds.ofx", CHECKING, 9, null],
      ]);
    });

    // Transfers between the household's own accounts reach the other account with the opposite sign,
    // so a correct file can match one account as written and another turned.
    it("a correct checking file with three card payments is placed on checking", async () => {
      await ingest(old.db, { transactions: [synced(CARD, "s-card-pay2", "2026-05-26", 300_00), synced(CARD, "s-card-pay3", "2026-04-26", 200_00)] }, provider);
      const f: StatementFile = { name: "checking-pays-card.ofx", statement: statement([["f-a", "2026-06-21", -1_42], ["f-b", "2026-06-22", -1_42], ["f-c", "2026-06-25", -44_27], ["p1", "2026-06-26", -500_00], ["p2", "2026-05-26", -300_00], ["p3", "2026-04-26", -200_00]]) };
      const plan = await planRebuild(old.db, [f]);
      expect([plan.files[0]!.accountId, plan.files[0]!.shared, plan.files[0]!.reversed]).toEqual([CHECKING, 3, null]);
    });

    it("a correct card file whose payments also match checking turned is placed on the card", async () => {
      await ingest(
        old.db,
        {
          transactions: [
            synced(CARD, "s-card-pay2", "2026-05-26", 300_00),
            synced(CARD, "s-card-pay3", "2026-04-26", 200_00),
            synced(CHECKING, "s-pay1", "2026-06-26", -500_00),
            synced(CHECKING, "s-pay2", "2026-05-26", -300_00),
            synced(CHECKING, "s-pay3", "2026-04-26", -200_00),
          ],
        },
        provider,
      );
      const f: StatementFile = { name: "card.qfx", statement: statement([["c2", "2026-06-24", -80_00], ["c3", "2026-06-25", -23_10], ["p1", "2026-06-26", 500_00], ["p2", "2026-05-26", 300_00], ["p3", "2026-04-26", 200_00]]) };
      const plan = await planRebuild(old.db, [f]);
      expect([plan.files[0]!.accountId, plan.files[0]!.shared, plan.files[0]!.reversed]).toEqual([CARD, 5, null]);
    });

    it("a file that matches one account as written and another turned, neither clearly ahead, has no account and is not called reversed", async () => {
      // As written: two shared with checking, not enough to place it. Turned: three with the card, not twice two.
      const f: StatementFile = { name: "unclear.ofx", statement: statement([["u1", "2026-06-22", -1_42], ["u2", "2026-06-25", -44_27], ["u3", "2026-06-24", 80_00], ["u4", "2026-06-25", 23_10], ["u5", "2026-06-26", -500_00]]) };
      const plan = await planRebuild(old.db, [f]);
      expect(plan.files[0]).toMatchObject({ accountId: null, shared: 0, reversed: null });
      // Not being called reversed, it can be placed by hand as any unplaced file can.
      expect((await planRebuild(old.db, [f], { "unclear.ofx": CHECKING })).files[0]).toMatchObject({ accountId: CHECKING, shared: 2, reversed: null });
    });

    it("4. is not what a file that matches nothing either way is called", async () => {
      const stray: StatementFile = { name: "stray.ofx", statement: statement([["x1", "2026-03-01", -1_00], ["x2", "2026-03-02", 3_00]]) };
      const plan = await planRebuild(old.db, [stray]);
      expect(plan.files[0]).toMatchObject({ accountId: null, shared: 0, reversed: null });
    });
  });

  it("refuses a database that is not empty, and the synthetic household", async () => {
    const plan = await planRebuild(old.db, [CHECKING_FILE]);
    await fresh.db.insert(householdMeta).values({ key: "anything", value: "x" });
    await expect(rebuild(old.db, fresh.db, plan, provider)).rejects.toThrow("not empty");
    expect(await fresh.db.select().from(bankTransactions)).toEqual([]);

    const synthetic = await openTestDb();
    const empty = await openTestDb();
    try {
      await seedSynthetic(synthetic.db);
      await expect(planRebuild(synthetic.db, [CHECKING_FILE])).rejects.toThrow("synthetic household");
      await expect(rebuild(synthetic.db, empty.db, plan, provider)).rejects.toThrow("synthetic household");
      expect(await empty.db.select().from(accounts)).toEqual([]);
    } finally {
      await synthetic.close();
      await empty.close();
    }
  });
});
