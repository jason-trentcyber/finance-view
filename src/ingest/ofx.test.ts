import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { accounts, annotations, bankTransactions, rules } from "@/db/schema";
import { FakeNamingProvider } from "@/naming/provider";
import { seedSynthetic } from "@/synthetic/seed";
import { ingest } from "./ingest";
import { importOfx, ofxExternalId, OfxError, parseOfx } from "./ofx";

// Everything here is invented: the institution, the account number and every transaction.
const tx = (fitId: string, posted: string, amount: string, name: string, memo?: string) =>
  `          <STMTTRN>
            <TRNTYPE>${amount.startsWith("-") ? "DEBIT" : "CREDIT"}
            <DTPOSTED>${posted}
            <TRNAMT>${amount}
            <FITID>${fitId}
            <NAME>${name}
${memo === undefined ? "" : `            <MEMO>${memo}\n`}          </STMTTRN>`;

const file = (transactions: string[], extra = "") => `OFXHEADER:100
DATA:OFXSGML
VERSION:102

<OFX>
  <SIGNONMSGSRSV1>
    <SONRS>
      <STATUS>
        <CODE>0
        <SEVERITY>INFO
      </STATUS>
      <DTSERVER>20260630120000.000
      <FI>
        <ORG>Harbor Bank (invented)
      </FI>
    </SONRS>
  </SIGNONMSGSRSV1>
  <BANKMSGSRSV1>
    <STMTTRNRS>
      <STMTRS>
        <CURDEF>USD
        <BANKACCTFROM>
          <BANKID>000000000
          <ACCTID>000111-S0009
          <ACCTTYPE>CHECKING
        </BANKACCTFROM>
        <BANKTRANLIST>
          <DTSTART>20260401
          <DTEND>20260630
${transactions.join("\n")}
        </BANKTRANLIST>
      </STMTRS>${extra}
    </STMTTRNRS>
  </BANKMSGSRSV1>
</OFX>
`;

const RENT = tx("20260502:77", "20260502", "-700.00", "INVENTED LANDLORD TYPE: WEB PMTS", "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS ID: 9000000001 C");
const GROCER = tx("20260410:12", "20260410.120000[-5:CDT]", "-78.52", "#000000000001 HARBOR GROCER &amp;", "Withdrawal POS #000000000001 HARBOR GROCER &amp; DELI 12 MAIN ST");
const PAY = tx("20260420:3", "20260420", "2305.43", "ACH INVENTED EMPLOYER TYPE: DIR D");
const LATE = tx("20260615:9", "20260615", "-25.00", "INVENTED CAFE", "Withdrawal Debit Card INVENTED CAFE");

describe("reading an OFX file", () => {
  it("takes the bank's id, date, signed amount and fuller text for each transaction", () => {
    const s = parseOfx(file([RENT, GROCER, PAY]));
    expect(s.accountNumber).toBe("000111-S0009");
    expect(s.transactions).toEqual([
      { fitId: "20260502:77", postedOn: "2026-05-02", amountCents: -700_00, description: "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS ID: 9000000001 C" },
      { fitId: "20260410:12", postedOn: "2026-04-10", amountCents: -78_52, description: "Withdrawal POS #000000000001 HARBOR GROCER & DELI 12 MAIN ST" },
      // No memo: the name is all there is.
      { fitId: "20260420:3", postedOn: "2026-04-20", amountCents: 2305_43, description: "ACH INVENTED EMPLOYER TYPE: DIR D" },
    ]);
  });

  it("reads the same from a file with closing tags on every field", () => {
    const xml = file([RENT, PAY]).replace(/^(\s*<([A-Z]+)>)([^<\n]+)$/gm, "$1$3</$2>");
    expect(xml).toContain("<TRNAMT>-700.00</TRNAMT>");
    expect(parseOfx(xml).transactions).toEqual(parseOfx(file([RENT, PAY])).transactions);
  });

  it("stops at anything it cannot read instead of importing part of a statement", () => {
    const bad: [string, string][] = [
      ["not a statement at all", "This is not an OFX file."],
      [file([]), "no transactions"],
      [file([RENT, RENT]), "Transaction 2 in the file repeats the id"],
      [file([RENT, tx("x1", "20260503", "-1.005", "A")]), "Transaction 2 in the file has an amount that cannot be read."],
      [file([tx("x1", "20260503", "12,00", "A")]), "amount that cannot be read"],
      [file([tx("x1", "20261340", "-1.00", "A")]), "date that cannot be read"],
      [file([tx("x1", "2026", "-1.00", "A")]), "date that cannot be read"],
      [file([RENT.replace(/\s*<FITID>.*\n/, "\n")]), "has no id"],
      [file([RENT.replace(/\s*<TRNAMT>.*\n/, "\n")]), "has no amount"],
      [file([RENT], "\n      <CCSTMTRS>\n      </CCSTMTRS>"), "more than one account"],
    ];
    for (const [text, message] of bad) expect(() => parseOfx(text), message).toThrow(message);
    for (const [text] of bad) expect(() => parseOfx(text)).toThrow(OfxError);
    // What is thrown never repeats the file's text: its amounts and descriptions stay out of logs.
    try {
      parseOfx(file([RENT, tx("x1", "20260503", "-1.005", "SECRET PAYEE")]));
    } catch (error) {
      expect((error as Error).message).not.toMatch(/SECRET|1\.005|700/);
    }
  });
});

describe("importing a statement file's history", () => {
  let h: DbHandle;
  const provider = new FakeNamingProvider();
  const ACCOUNT = "sf-checking";
  const rows = () =>
    h.db
      .select({ externalId: bankTransactions.externalId, postedOn: bankTransactions.postedOn, amountCents: bankTransactions.amountCents, description: bankTransactions.originalDescription })
      .from(bankTransactions)
      .where(eq(bankTransactions.accountId, ACCOUNT))
      .orderBy(bankTransactions.postedOn, bankTransactions.externalId);
  const synced = (externalId: string, postedOn: string, amountCents: number, description: string) => ({ accountId: ACCOUNT, externalId, postedOn, amountCents, description, balanceCents: null });

  beforeEach(async () => {
    h = await openTestDb();
    await h.db.insert(accounts).values({ id: ACCOUNT, name: "Checking (invented)", institution: "Harbor Bank (invented)", type: "checking", class: "asset", source: "synced", lastUpdatedAt: new Date("2026-06-30T00:00:00Z") });
    // What the aggregator holds: history from 1 June on.
    await ingest(h.db, { transactions: [synced("TRN-1", "2026-06-01", -700_00, "Withdrawal ACH INVENTED LANDLORD"), synced("TRN-2", "2026-06-15", -25_00, "INVENTED CAFE")] }, provider);
  });
  afterEach(async () => {
    await h.close();
  });

  it("adds only what is dated before the synced history, and leaves the rest to the sync", async () => {
    const onTheFirstDay = tx("20260601:5", "20260601", "-700.00", "INVENTED LANDLORD");
    const result = await importOfx(h.db, { statement: parseOfx(file([RENT, GROCER, PAY, LATE, onTheFirstDay])), accountId: ACCOUNT, provider });
    expect(result).toMatchObject({ inFile: 5, inserted: 3, skipped: 0, leftToSync: 2, syncedFrom: "2026-06-01", from: "2026-04-10", to: "2026-05-02" });
    expect(await rows()).toEqual([
      { externalId: ofxExternalId("20260410:12"), postedOn: "2026-04-10", amountCents: -78_52, description: "Withdrawal POS #000000000001 HARBOR GROCER & DELI 12 MAIN ST" },
      { externalId: ofxExternalId("20260420:3"), postedOn: "2026-04-20", amountCents: 2305_43, description: "ACH INVENTED EMPLOYER TYPE: DIR D" },
      { externalId: ofxExternalId("20260502:77"), postedOn: "2026-05-02", amountCents: -700_00, description: "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS ID: 9000000001 C" },
      { externalId: "TRN-1", postedOn: "2026-06-01", amountCents: -700_00, description: "Withdrawal ACH INVENTED LANDLORD" },
      { externalId: "TRN-2", postedOn: "2026-06-15", amountCents: -25_00, description: "INVENTED CAFE" },
    ]);
  });

  it("changes nothing when the same file, or one that overlaps it, is imported again", async () => {
    await importOfx(h.db, { statement: parseOfx(file([RENT, GROCER])), accountId: ACCOUNT, provider });
    const before = await rows();
    expect(await importOfx(h.db, { statement: parseOfx(file([RENT, GROCER])), accountId: ACCOUNT, provider })).toMatchObject({ inserted: 0, skipped: 2 });
    expect(await rows()).toEqual(before);
    // An overlapping file reaching further back adds only what is new. The cut-off is still the synced history, not the earlier import.
    const overlap = await importOfx(h.db, { statement: parseOfx(file([RENT, GROCER, PAY, LATE])), accountId: ACCOUNT, provider });
    expect(overlap).toMatchObject({ inserted: 1, skipped: 2, leftToSync: 1, syncedFrom: "2026-06-01" });
    expect((await rows()).length).toBe(before.length + 1);
  });

  it("names what it imports by the rules already here, including a rule for one amount", async () => {
    await h.db.insert(rules).values({ pattern: "INVENTED LANDLORD", match: "contains", readableName: "Rent", categoryId: "home", origin: "user", amountCents: -700_00 });
    const cheaper = tx("20260402:1", "20260402", "-650.00", "INVENTED LANDLORD", "Withdrawal ACH INVENTED LANDLORD TYPE: WEB PMTS");
    const result = await importOfx(h.db, { statement: parseOfx(file([RENT, cheaper])), accountId: ACCOUNT, provider });
    expect(result).toMatchObject({ inserted: 2, named: 1, needsReview: 1 });
    const named = await h.db
      .select({ externalId: bankTransactions.externalId, name: annotations.readableName, status: annotations.status })
      .from(bankTransactions)
      .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
      .where(eq(bankTransactions.postedOn, "2026-05-02"));
    expect(named).toEqual([{ externalId: ofxExternalId("20260502:77"), name: "Rent", status: "rule" }]);
  });

  it("imports everything into an account with no synced history", async () => {
    await h.db.insert(accounts).values({ id: "empty", name: "Savings (invented)", institution: "Harbor Bank (invented)", type: "savings", class: "asset", source: "synced", lastUpdatedAt: new Date("2026-06-30T00:00:00Z") });
    expect(await importOfx(h.db, { statement: parseOfx(file([RENT, LATE])), accountId: "empty", provider })).toMatchObject({ inserted: 2, leftToSync: 0, syncedFrom: null });
  });

  it("refuses an account that is not here, and the synthetic household's database", async () => {
    await expect(importOfx(h.db, { statement: parseOfx(file([RENT])), accountId: "nope", provider })).rejects.toThrow("No account here has that id.");
    const synthetic = await openTestDb();
    try {
      await seedSynthetic(synthetic.db);
      const [any] = await synthetic.db.select({ id: accounts.id }).from(accounts);
      const count = async () => (await synthetic.db.select({ id: bankTransactions.id }).from(bankTransactions)).length;
      const before = await count();
      await expect(importOfx(synthetic.db, { statement: parseOfx(file([RENT])), accountId: any!.id, provider })).rejects.toThrow("synthetic household");
      expect(await count()).toBe(before);
    } finally {
      await synthetic.close();
    }
  });
});
