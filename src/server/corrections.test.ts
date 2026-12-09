import { normalizeDescription, ruleMatches } from "@/naming/rules";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc, eq } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { annotations, bankTransactions, rules } from "@/db/schema";
import { ingest } from "@/ingest/ingest";
import { FakeNamingProvider } from "@/naming/provider";
import { generateHousehold } from "@/synthetic/household";
import { seedSynthetic } from "@/synthetic/seed";
import { BOILERPLATE_WORDS, correctTransaction, CorrectionError, listCorrections, SHORTENED_DESCRIPTION_LENGTH, suggestPattern, undoCorrection } from "./corrections";

let h: DbHandle;
beforeAll(async () => {
  h = await openTestDb();
  await seedSynthetic(h.db);
});
afterAll(async () => h.close());

async function snapshot() {
  return {
    annotations: await h.db.select().from(annotations).orderBy(asc(annotations.transactionId)),
    rules: await h.db.select().from(rules).orderBy(asc(rules.id)),
    bank: await h.db.select().from(bankTransactions).orderBy(asc(bankTransactions.id)),
  };
}

async function byDescription(description: string) {
  return h.db
    .select({ id: bankTransactions.id, name: annotations.readableName, category: annotations.categoryId, status: annotations.status })
    .from(bankTransactions)
    .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
    .where(eq(bankTransactions.originalDescription, description));
}

let n = 0;
const newTx = (description: string) => ({ accountId: "checking", externalId: `future-${++n}`, postedOn: "2026-11-28", amountCents: -1500, description, balanceCents: null });

describe("check 9: a correction that does not stick or cannot be undone", () => {
  it("correcting one transaction without a rule changes only that transaction, and sticks", async () => {
    const [cafe1, cafe2] = await byDescription("CORNER BEAN CAFE");
    const { affected } = await correctTransaction(h.db, { transactionId: cafe1!.id, readableName: "Corner Bean", categoryId: "dining" });
    expect(affected).toBe(1);
    expect((await byDescription("CORNER BEAN CAFE")).find((r) => r.id === cafe1!.id)).toMatchObject({ name: "Corner Bean", status: "manual" });
    expect((await byDescription("CORNER BEAN CAFE")).find((r) => r.id === cafe2!.id)).toMatchObject({ name: "Corner Bean Cafe", status: "rule" });
  });

  it("a correction can create a rule that applies to matching existing and future transactions; undo restores the previous state exactly", async () => {
    const before = await snapshot();
    const [stall] = await byDescription("SQ *MRKT STALL 7");
    expect(stall).toMatchObject({ name: null, status: "needs_review" });

    const pattern = suggestPattern("SQ *MRKT STALL 7");
    expect(pattern).toBe("SQ MRKT STALL");
    const result = await correctTransaction(h.db, { transactionId: stall!.id, readableName: "Market stall", categoryId: "groceries", rule: { pattern, match: "contains" } });
    expect(result.ruleId).not.toBeNull();

    // Existing transactions: the corrected one, plus any other that matches.
    expect((await byDescription("SQ *MRKT STALL 7"))[0]).toMatchObject({ name: "Market stall", category: "groceries", status: "manual" });

    // Future transactions: ingestion applies the person's rule.
    await ingest(h.db, { transactions: [newTx("SQ *MRKT STALL 12")] }, new FakeNamingProvider());
    expect((await byDescription("SQ *MRKT STALL 12"))[0]).toMatchObject({ name: "Market stall", category: "groceries", status: "rule" });

    // Undo.
    await undoCorrection(h.db, result.correctionId);
    const after = await snapshot();
    const futureId = (await byDescription("SQ *MRKT STALL 12"))[0]!.id;
    expect(after.rules).toEqual(before.rules);
    expect(after.annotations.filter((a) => a.transactionId !== futureId)).toEqual(before.annotations);
    expect(after.bank.filter((b) => b.id !== futureId)).toEqual(before.bank);
    // The transaction that arrived after the rule is named as if the rule had never existed.
    expect((await byDescription("SQ *MRKT STALL 12"))[0]).toMatchObject({ name: null, category: null, status: "needs_review" });
  });

  it("a rule overrides seed-rule names on existing transactions but leaves hand-named ones alone; undo puts every one back", async () => {
    const before = await snapshot();
    const cafes = await byDescription("CORNER BEAN CAFE");
    const handNamed = cafes.find((c) => c.status === "manual")!;
    const target = cafes.find((c) => c.status === "rule")!;
    const { correctionId, affected } = await correctTransaction(h.db, { transactionId: target.id, readableName: "Bean Cafe", categoryId: "dining", rule: { pattern: "CORNER BEAN", match: "contains" } });
    expect(affected).toBe(cafes.length - 1);
    const now = await byDescription("CORNER BEAN CAFE");
    expect(now.filter((c) => c.name === "Bean Cafe")).toHaveLength(cafes.length - 1);
    expect(now.find((c) => c.id === handNamed.id)!.name).toBe("Corner Bean");

    await undoCorrection(h.db, correctionId);
    const after = await snapshot();
    expect(after.annotations).toEqual(before.annotations);
    expect(after.rules).toEqual(before.rules);
  });

  it("refuses to undo twice, and refuses to undo under a later correction of the same transaction", async () => {
    const [t] = await byDescription("POS DEBIT 88213 TERMINAL 22");
    const first = await correctTransaction(h.db, { transactionId: t!.id, readableName: "Parking", categoryId: "transport" });
    const second = await correctTransaction(h.db, { transactionId: t!.id, readableName: "City parking", categoryId: "transport" });
    await expect(undoCorrection(h.db, first.correctionId)).rejects.toThrow(CorrectionError);
    await undoCorrection(h.db, second.correctionId);
    await expect(undoCorrection(h.db, second.correctionId)).rejects.toThrow(/already undone/);
    await undoCorrection(h.db, first.correctionId);
    expect((await byDescription("POS DEBIT 88213 TERMINAL 22"))[0]).toMatchObject({ name: null, status: "needs_review" });
  });

  it("refuses a rule that does not match the transaction being corrected", async () => {
    const [t] = await byDescription("POS DEBIT 88213 TERMINAL 22");
    await expect(correctTransaction(h.db, { transactionId: t!.id, readableName: "X", categoryId: "fees", rule: { pattern: "NOTHING LIKE IT", match: "contains" } })).rejects.toThrow(/does not match/);
  });
});

describe("check 7 through the application path", () => {
  it("a correction that also tries to change the amount, date, description or balance is refused and changes nothing", async () => {
    const before = await snapshot();
    const [t] = await byDescription("CHECKCARD 0917 KLMNO LLC 4471");
    for (const extra of [{ amountCents: 0 }, { postedOn: "2020-01-01" }, { originalDescription: "Nice name" }, { originalBalanceCents: 1 }]) {
      await expect(correctTransaction(h.db, { transactionId: t!.id, readableName: "Klmno", categoryId: "shopping", ...extra } as never)).rejects.toThrow();
    }
    expect(await snapshot()).toEqual(before);
  });
});

describe("the suggested rule pattern", () => {
  /** Invented descriptions in real bank formats, each with the payee it should name. */
  const BANK_FORMATS: { description: string; payee: string; expected: string }[] = [
    // ACH lines with TYPE:, ID:, CO: and NAME: fields. The account holder's NAME is not the payee.
    { description: "ACH DEBIT TYPE: AUTOPAY ID: 4417730092 CO: HARBORLINE MUTUAL INS NAME: SAMPLE PERSON", payee: "HARBORLINE MUTUAL INS", expected: "HARBORLINE MUTUAL INS" },
    { description: "ELECTRONIC WITHDRAWAL TYPE: ONLINE PMT ID: 9101234567 CO: CITY WATER UTIL NAME: SAMPLE PERSON", payee: "CITY WATER UTIL", expected: "CITY WATER UTIL" },
    { description: "DEPOSIT ACH TYPE: PAYROLL ID: 1112223334 CO: INVENTED EMPLOYER NAME: SAMPLE PERSON", payee: "INVENTED EMPLOYER", expected: "INVENTED EMPLOYER" },
    {
      description: "ORIG CO NAME:INVENTED EMPLOYER ORIG ID:9876543210 DESC DATE:261130 CO ENTRY DESCR:PAYROLL SEC:PPD TRACE#:021000021234567 EED:261130 IND ID:00012 IND NAME:SAMPLE PERSON TRN: 3341234567TC",
      payee: "INVENTED EMPLOYER",
      expected: "INVENTED EMPLOYER ORIG",
    },
    { description: "INVENTED UTILITY CO DES:BILL PAY ID:XXXXX44190 INDN:SAMPLE PERSON CO ID:XXXXX12345 PPD", payee: "INVENTED UTILITY", expected: "INVENTED UTILITY CO" },
    // Card purchases with a store number and a city.
    { description: "WITHDRAWAL DEBIT CARD PURCHASE 11/28 NORTHGATE GROCERS #0412 SPRINGFIELD IL CARD 4471", payee: "NORTHGATE GROCERS", expected: "NORTHGATE GROCERS" },
    { description: "DEBIT CARD PURCHASE XXXXX1234 BLUE HERON HARDWARE 0098 MAPLETON OR", payee: "BLUE HERON HARDWARE", expected: "BLUE HERON HARDWARE" },
    { description: "CHECKCARD 1128 SUNNYSIDE BAKERY 5512 GREATER RIVERTON METROPOLITAN AREA SHOPPING CENTER", payee: "SUNNYSIDE BAKERY", expected: "SUNNYSIDE BAKERY" },
    { description: "PURCHASE AUTHORIZED ON 11/27 OAKMONT CYCLE AND SKI SUPPLY OUTFITTERS RIVERTON WA S586331234567 CARD 4471", payee: "OAKMONT CYCLE", expected: "OAKMONT CYCLE AND SKI SUPPLY" },
    // POS # lines with a long reference.
    { description: "POS #401928374655 PINECREST FUEL STOP 7781 LAKEVIEW", payee: "PINECREST FUEL STOP", expected: "PINECREST FUEL STOP" },
    { description: "POS # 20261130884512 TALLOW CANDLE CO 0412 NORTH SPRINGFIELD STATION HEIGHTS PLAZA AREA", payee: "TALLOW CANDLE", expected: "TALLOW CANDLE CO" },
    { description: "POS PURCHASE MAPLE STREET PHARMACY #2231 RIVERTON WY 11/30 08:41 CARD XXXX4471 REF 88213004417", payee: "MAPLE STREET PHARMACY", expected: "POS PURCHASE MAPLE STREET PHARMACY" },
    // SQ * lines.
    { description: "SQ *MRKT STALL 7", payee: "MRKT STALL", expected: "SQ MRKT STALL" },
    { description: "SQ *FIELD & FURROW FARM STAND RIVERTON WA ORDER NUMBER IS LONG ENOUGH TO BE CUT SHORT", payee: "FIELD & FURROW", expected: "SQ FIELD & FURROW FARM STAND RIVERTON WA ORDER NUMBER IS LONG" },
  ];
  /** Every description in the synthetic household, so the checks cover the seed's formats as well. */
  const SEEDED = [...new Set(generateHousehold().transactions.map((t) => t.description))];
  const ALL = [...BANK_FORMATS.map((c) => c.description), ...SEEDED];
  const words = (s: string) => normalizeDescription(s).split(" ");

  it("names the payee in each bank format", () => {
    for (const { description, payee, expected } of BANK_FORMATS) {
      const pattern = suggestPattern(description);
      expect(pattern, description).toBe(expected);
      expect(pattern, description).toContain(payee);
    }
  });

  it("check 1: a suggestion always matches its own transaction", () => {
    for (const description of ALL) {
      const pattern = suggestPattern(description);
      expect(normalizeDescription(description), description).toContain(pattern);
      expect(ruleMatches({ pattern, match: "contains" }, description, -100), description).toBe(true);
    }
  });

  it("check 2: a suggestion for a long description also matches its first 64 characters when the payee is within them", () => {
    const long = BANK_FORMATS.filter((c) => c.description.length > SHORTENED_DESCRIPTION_LENGTH);
    const payeeWithin = long.filter((c) => c.description.slice(0, SHORTENED_DESCRIPTION_LENGTH).includes(c.payee));
    // Enough long cases of both kinds that the check means something.
    expect(payeeWithin.length).toBeGreaterThanOrEqual(6);
    expect(long.length).toBeGreaterThan(payeeWithin.length);
    for (const { description } of payeeWithin) {
      const shortened = description.slice(0, SHORTENED_DESCRIPTION_LENGTH);
      expect(ruleMatches({ pattern: suggestPattern(description), match: "contains" }, shortened, -100), description).toBe(true);
    }
  });

  it("check 3: no suggestion is only the bank's boilerplate", () => {
    for (const description of ALL) {
      const pattern = suggestPattern(description);
      expect(
        words(pattern).some((w) => !BOILERPLATE_WORDS.has(w)),
        `${description} -> ${pattern}`,
      ).toBe(true);
    }
    // Boilerplate followed by the payee keeps the payee.
    expect(suggestPattern("WITHDRAWAL DEBIT CARD PURCHASE 11/28 NORTHGATE GROCERS #0412")).toBe("NORTHGATE GROCERS");
    expect(suggestPattern("POS PURCHASE NORTHGATE GROCERS 0412")).toBe("POS PURCHASE NORTHGATE GROCERS");
  });

  it("check 4: a suggestion holds no word with a digit unless the description offers nothing else", () => {
    for (const description of ALL) {
      const pattern = suggestPattern(description);
      const offersOther = words(description).some((w) => !/\d/.test(w) && w.length >= 3 && !BOILERPLATE_WORDS.has(w));
      if (offersOther) expect(words(pattern).some((w) => /\d/.test(w)), `${description} -> ${pattern}`).toBe(false);
    }
    // Where nothing else is on offer, the whole description, numbers included.
    expect(suggestPattern("MOBILE DEPOSIT REF 55102")).toBe("MOBILE DEPOSIT REF 55102");
    expect(suggestPattern("A1 B2 C3")).toBe("A1 B2 C3");
    // A non-payee field is used when it is all there is, rather than a number.
    expect(suggestPattern("ACH TYPE: INSURANCE ID: 4417730092")).toBe("INSURANCE");
  });

  it("check 5: the earlier cases still give a pattern that matches and names the payee", () => {
    // Old and new are the same for every one of these.
    const cases: [string, string][] = [
      ["SQ *MRKT STALL 7", "SQ MRKT STALL"],
      ["ACH INVENTED EMPLOYER 4471 PAYROLL", "ACH INVENTED EMPLOYER"],
      ["0091 PAYROLL INVENTED EMPLOYER", "PAYROLL INVENTED EMPLOYER"],
      ["ACH 12 INVENTED EMPLOYER PAYROLL 99 X", "INVENTED EMPLOYER PAYROLL"],
      ["CORNER BEAN CAFE", "CORNER BEAN CAFE"],
      ["A1 B2 C3", "A1 B2 C3"],
      ["TO 4471 AB", "TO 4471 AB"],
    ];
    for (const [description, expected] of cases) {
      const pattern = suggestPattern(description);
      expect(pattern, description).toBe(expected);
      expect(ruleMatches({ pattern, match: "contains" }, description, -100), description).toBe(true);
    }
  });
});

describe("a category without a name", () => {
  let d: DbHandle;
  beforeAll(async () => {
    d = await openTestDb();
    await seedSynthetic(d.db);
  });
  afterAll(async () => d.close());
  const stall = async () =>
    (
      await d.db
        .select({ id: bankTransactions.id, name: annotations.readableName, categoryId: annotations.categoryId, status: annotations.status })
        .from(bankTransactions)
        .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
        .where(eq(bankTransactions.originalDescription, "SQ *MRKT STALL 7"))
    )[0]!;

  it("gives the transaction its category, leaves it unnamed and out of the review queue, and undo puts it back", async () => {
    const before = await stall();
    expect(before).toMatchObject({ name: null, categoryId: null, status: "needs_review" });
    const { correctionId, affected } = await correctTransaction(d.db, { transactionId: before.id, readableName: "   ", categoryId: "groceries", rule: null });
    expect(affected).toBe(1);
    expect(await stall()).toMatchObject({ name: null, categoryId: "groceries", status: "manual" });
    expect((await listCorrections(d.db, 1))[0]!.summary).toBe("SQ *MRKT STALL 7 → Groceries");
    await undoCorrection(d.db, correctionId);
    expect(await stall()).toEqual(before);
  });

  it("refuses a rule without a name, and saves nothing", async () => {
    const before = await stall();
    await expect(correctTransaction(d.db, { transactionId: before.id, readableName: "", categoryId: "groceries", rule: { pattern: "MRKT STALL", match: "contains" } })).rejects.toThrow("a rule needs a name");
    expect(await stall()).toEqual(before);
    expect(await d.db.select().from(rules).where(eq(rules.origin, "user"))).toEqual([]);
  });
});

describe("a rule limited to one amount", () => {
  let d: DbHandle;
  beforeAll(async () => {
    d = await openTestDb();
    await seedSynthetic(d.db);
  });
  afterAll(async () => d.close());
  const cafes = () =>
    d.db
      .select({ id: bankTransactions.id, externalId: bankTransactions.externalId, amountCents: bankTransactions.amountCents, name: annotations.readableName, status: annotations.status })
      .from(bankTransactions)
      .innerJoin(annotations, eq(annotations.transactionId, bankTransactions.id))
      .where(eq(bankTransactions.originalDescription, "CORNER BEAN CAFE"))
      .orderBy(asc(bankTransactions.id));

  it("names that amount only, among transactions here and ones that arrive later, and undo removes it", async () => {
    const before = await cafes();
    const target = before[0]!;
    const sameAmount = before.filter((c) => c.amountCents === target.amountCents).length;
    // The seed has the same description at other amounts, or this would prove nothing.
    expect(before.length).toBeGreaterThan(sameAmount);

    const { correctionId, ruleId, affected } = await correctTransaction(d.db, { transactionId: target.id, readableName: "Rent", categoryId: "home", rule: { pattern: "CORNER BEAN", match: "contains", sameAmountOnly: true } });
    expect(affected).toBe(sameAmount);
    for (const c of await cafes()) expect(c.name, `${c.amountCents}`).toBe(c.amountCents === target.amountCents ? "Rent" : "Corner Bean Cafe");
    // The amount on the rule is the bank's, read here.
    expect((await d.db.select().from(rules).where(eq(rules.id, ruleId!)))[0]).toMatchObject({ amountCents: target.amountCents, origin: "user" });

    const later = (externalId: string, amountCents: number) => ({ accountId: "card-everyday", externalId, postedOn: "2026-11-29", amountCents, description: "CORNER BEAN CAFE", balanceCents: null });
    await ingest(d.db, { transactions: [later("later-same", target.amountCents), later("later-other", target.amountCents - 1), later("later-refund", -target.amountCents)] }, new FakeNamingProvider());
    const arrived = new Map((await cafes()).map((c) => [c.externalId, c]));
    expect(arrived.get("later-same")).toMatchObject({ name: "Rent", status: "rule" });
    expect(arrived.get("later-other")).toMatchObject({ name: "Corner Bean Cafe", status: "rule" });
    expect(arrived.get("later-refund")).toMatchObject({ name: "Corner Bean Cafe", status: "rule" });

    await undoCorrection(d.db, correctionId);
    for (const c of await cafes()) expect(c.name, `${c.externalId}`).toBe("Corner Bean Cafe");
    expect(await d.db.select().from(rules).where(eq(rules.origin, "user"))).toEqual([]);
  });

  it("refuses a request that supplies the amount itself", async () => {
    const [target] = await cafes();
    const rule = { pattern: "CORNER BEAN", match: "contains", amountCents: -1 };
    await expect(correctTransaction(d.db, { transactionId: target!.id, readableName: "Rent", categoryId: "home", rule } as never)).rejects.toThrow();
    expect(await d.db.select().from(rules).where(eq(rules.origin, "user"))).toEqual([]);
  });
});
