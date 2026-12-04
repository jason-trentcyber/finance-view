import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { asc } from "drizzle-orm";
import { openTestDb, type Db, type DbHandle } from "@/db/client";
import { accounts, bankTransactions, corrections, transferExclusions, transferLinks } from "@/db/schema";
import { computeCashflow } from "@/domain/cashflow";
import { detectRecurring } from "@/domain/recurring";
import type { LedgerAccount } from "@/domain/ledger";
import { ingest, linkTransfers, type IngestionBatch } from "@/ingest/ingest";
import { accountKind, linkCandidates, matchTransfers, pairByHand, unlinkedByAmount, type AccountKind } from "@/ingest/transfers";
import { FakeNamingProvider } from "@/naming/provider";
import { correctTransaction, CorrectionError, listCorrections, undoCorrection } from "./corrections";
import { loadAccounts, loadTransactions } from "./ledger";
import { ALREADY_LINKED, linkTransfer, NAMED_SINCE, unlinkTransfer } from "./transfers";

// Issue #5: a wrong transfer pairing can be corrected, and a missed one made.
// Issue #29: every test starts from its own freshly ingested database, so none depends on another or on the order they run in.

const LOAN = "AUTO LOAN PMT 0041";
const CARD_IN = "PAYMENT THANK YOU";
const CARD_OUT = "CARD PAYMENT ONLINE";
const WIRE_OUT = "WIRE OUT 5521";
const WIRE_IN = "WIRE IN 5521";

let h: DbHandle;
let accts: LedgerAccount[];
const provider = new FakeNamingProvider();
let n = 0;
const t = (accountId: string, postedOn: string, amountCents: number, description: string): IngestionBatch["transactions"][number] => ({
  accountId,
  externalId: `t-${++n}`,
  postedOn,
  amountCents,
  description,
  balanceCents: null,
});

/** Called in each group that needs it: a database of its own for every test, ingested from scratch. */
function freshDatabase() {
  beforeEach(setUp);
  afterEach(async () => h.close());
}
async function setUp() {
  n = 0;
  h = await openTestDb();
  const at = new Date("2026-07-01T00:00:00Z");
  await h.db.insert(accounts).values([
    { id: "chk", name: "Checking", institution: "Bank", type: "checking", class: "asset", source: "synced", lastUpdatedAt: at },
    { id: "sav", name: "Savings", institution: "Bank", type: "savings", class: "asset", source: "synced", lastUpdatedAt: at },
    { id: "card", name: "Card", institution: "Bank", type: "credit_card", class: "liability", source: "synced", lastUpdatedAt: at },
  ]);
  await ingest(
    h.db,
    {
      transactions: [
        // A car loan payment no rule knows, the same amount as one month's card payment.
        t("chk", "2026-03-03", -35_000, LOAN),
        t("chk", "2026-04-03", -35_000, LOAN),
        t("chk", "2026-05-04", -35_000, LOAN),
        t("chk", "2026-06-03", -35_000, LOAN),
        // The real card payment left checking on the 2nd and reached the card on the 5th;
        // the loan payment on the 4th is closer, so matching pairs that with the card instead.
        t("chk", "2026-05-02", -35_000, CARD_OUT),
        t("card", "2026-05-05", 35_000, CARD_IN),
        // Nine days apart: outside the matcher's window.
        t("chk", "2026-06-01", -20_000, WIRE_OUT),
        t("sav", "2026-06-10", 20_000, WIRE_IN),
        t("sav", "2026-06-11", 20_001, "INTEREST ADJ"),
      ],
    },
    provider,
  );
  accts = await loadAccounts(h.db);
}

const txs = () => loadTransactions(h.db);
const find = async (description: string, postedOn?: string) => (await txs()).find((x) => x.originalDescription === description && (!postedOn || x.postedOn === postedOn))!;
const links = async () => (await h.db.select().from(transferLinks).orderBy(asc(transferLinks.id))).map((l) => [l.outTransactionId, l.inTransactionId, l.kind]);
const exclusions = () => h.db.select().from(transferExclusions);
const bank = () => h.db.select().from(bankTransactions).orderBy(asc(bankTransactions.id));
// Checking only: an unnamed credit to the card reads as a refund, which would hide the difference being tested.
const may = async () => computeCashflow(await txs(), accts, ["2026-05"], ["chk"])[0]!;
const loanSeries = async () => detectRecurring(await txs(), accts, "2026-06-15").find((s) => s.key.includes("auto loan pmt"));
async function refusal(p: Promise<unknown>) {
  const e = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(e).toBeInstanceOf(CorrectionError);
  return (e as Error).message;
}
/** The other sides the correction dialog would offer for a transaction, as the transaction list works them out. */
async function offered(id: number) {
  const all = await txs();
  const tx = all.find((x) => x.id === id)!;
  return linkCandidates(tx, unlinkedByAmount(all).get(-tx.amountCents) ?? [], (accountId) => accountKind(accts.find((a) => a.id === accountId)?.type ?? "")).map((o) => o.id);
}

type Query = Record<string, (...args: unknown[]) => unknown>;
const passThrough = (target: object, prop: string | symbol) => {
  const value: unknown = Reflect.get(target, prop, target);
  return typeof value === "function" ? value.bind(target) : value;
};
/**
 * A database as a request sees it when another request commits between its
 * check and its write: the next read of transfer_links answers `stale`,
 * whatever is really there. The test database has one connection, so two
 * requests cannot truly overlap; this stands in for the one that read first.
 */
function withStaleLinks(db: Db, stale: unknown[]): Db {
  let used = false;
  const wrap = <T extends object>(target: T): T =>
    new Proxy(target, {
      get(t, prop) {
        if (prop === "transaction") return (run: (tx: object) => unknown) => (t as unknown as Db).transaction((tx) => run(wrap(tx)) as Promise<unknown>);
        if (prop !== "select") return passThrough(t, prop);
        return (...args: unknown[]) =>
          new Proxy((t as unknown as Query).select!(...args) as object, {
            get(query, p) {
              if (p !== "from") return passThrough(query, p);
              return (table: unknown) => {
                if (table !== transferLinks || used) return (query as Query).from!(table);
                used = true;
                return Object.assign(Promise.resolve(stale), { where: () => Promise.resolve(stale) });
              };
            },
          });
      },
    });
  return wrap(db);
}

/** The same database, noting every row lock a transaction asks for (`.for("update")`). */
function notingLocks(db: Db, locks: string[]): Db {
  const chain = <T extends object>(query: T): T =>
    new Proxy(query, {
      get(q, p) {
        const value: unknown = Reflect.get(q, p, q);
        if (typeof value !== "function" || p === "then" || p === "catch" || p === "finally") return passThrough(q, p);
        return (...args: unknown[]) => {
          if (p === "for") locks.push(String(args[0]));
          const next: unknown = value.apply(q, args);
          return next && typeof next === "object" ? chain(next) : next;
        };
      },
    });
  return new Proxy(db, {
    get(t, prop) {
      if (prop !== "transaction") return passThrough(t, prop);
      return (run: (tx: object) => unknown) =>
        t.transaction(
          (tx) =>
            run(
              new Proxy(tx, {
                get(x, p) {
                  if (p !== "select") return passThrough(x, p);
                  return (...args: unknown[]) => chain((x as unknown as Query).select!(...args) as object);
                },
              }),
            ) as Promise<unknown>,
        );
    },
  });
}

describe("a wrong transfer pairing can be corrected", () => {
  freshDatabase();

  it("starts from the mistake: the loan payment is paired with the card payment and missing from cashflow and recurring charges", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    expect(loan).toMatchObject({ transferKind: "card_payment", transferWith: cardIn.id });
    expect(cardIn).toMatchObject({ transferKind: "card_payment", transferWith: loan.id });
    // Only the real card payment, which found no partner, shows as spending in May.
    expect((await may()).spendingCents).toBe(35_000);
    // March, April, June: the gap where May should be means no monthly series is found.
    expect(await loanSeries()).toBeUndefined();
  });

  it("marking the pair as not a transfer puts the loan payment in cashflow and recurring charges, and undo restores the pair exactly", async () => {
    const [bankBefore, linksBefore] = [await bank(), await links()];
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const linkRow = async () => (await h.db.select().from(transferLinks)).find((l) => l.inTransactionId === cardIn.id)!;
    const rowBefore = await linkRow();

    // Asked from the card side, to show either side of the pair will do.
    const { correctionId } = await unlinkTransfer(h.db, { transactionId: cardIn.id, withTransactionId: loan.id });
    expect(await find(LOAN, "2026-05-04")).toMatchObject({ transferKind: null, transferWith: null });
    expect(await find(CARD_IN)).toMatchObject({ transferKind: null, transferWith: null });
    expect((await may()).spendingCents).toBe(70_000);
    // Across every account the total has not moved yet: until the card credit finds its real other side
    // (the next import, or a link by hand), it is an unnamed credit on a card, which reads as a refund.
    expect(computeCashflow(await txs(), accts, ["2026-05"])[0]!.spendingCents).toBe(35_000);
    expect((await loanSeries())?.occurrences.map((o) => o.date)).toEqual(["2026-03-03", "2026-04-03", "2026-05-04", "2026-06-03"]);
    expect(await exclusions()).toEqual([{ outTransactionId: loan.id, inTransactionId: cardIn.id }]);
    expect((await listCorrections(h.db))[0]).toMatchObject({ id: correctionId, summary: `Not a transfer: ${LOAN} and ${CARD_IN}`, undoneAt: null });

    await undoCorrection(h.db, correctionId);
    expect(await links()).toEqual(linksBefore);
    // Exactly, except the row itself: the pair comes back as a new row with a new id, not the old row.
    // Harmless today, since nothing refers to a link by its row id; if something ever does, undo must restore the row.
    expect(await linkRow()).toEqual({ ...rowBefore, id: expect.any(Number) });
    expect((await linkRow()).id).toBeGreaterThan(rowBefore.id);
    expect(await exclusions()).toEqual([]);
    expect((await may()).spendingCents).toBe(35_000);
    expect(await loanSeries()).toBeUndefined();
    expect(await refusal(undoCorrection(h.db, correctionId))).toBe("already undone");
    expect(await bank()).toEqual(bankBefore);
  });

  it("the choice survives re-ingestion: the pair is not linked again, and the card payment finds its real other side", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const cardOut = await find(CARD_OUT);
    const { correctionId } = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });

    const result = await ingest(h.db, { transactions: [t("chk", "2026-06-20", -1_250, "CORNER SHOP")] }, provider);
    expect(result.transfersLinked).toBe(1);
    expect(await find(LOAN, "2026-05-04")).toMatchObject({ transferKind: null, transferWith: null });
    expect(await find(CARD_IN)).toMatchObject({ transferKind: "card_payment", transferWith: cardOut.id });
    // May now reads correctly: the loan payment counts, the card payment does not.
    expect((await may()).spendingCents).toBe(35_000);
    expect((await loanSeries())?.occurrences).toHaveLength(4);

    // And again, with nothing new to pair.
    expect((await ingest(h.db, { transactions: [t("chk", "2026-06-21", -900, "CORNER SHOP")] }, provider)).transfersLinked).toBe(0);
    expect(await find(LOAN, "2026-05-04")).toMatchObject({ transferKind: null });

    // The old pairing cannot come back over the new one. Decided (#29): this is final. The unlink is never
    // undone and its exclusion row stays; the message says what to do instead.
    expect(await refusal(undoCorrection(h.db, correctionId))).toBe(
      "one of these has since been paired with another transaction; mark that pair as not a transfer, then link these two by hand",
    );
    expect(await find(CARD_IN)).toMatchObject({ transferWith: cardOut.id });
    expect(await exclusions()).toEqual([{ outTransactionId: loan.id, inTransactionId: cardIn.id }]);
    expect((await listCorrections(h.db)).find((c) => c.id === correctionId)!.undoneAt).toBeNull();
  });

  it("refuses a transaction that is not part of a transfer, and input carrying anything else", async () => {
    const loan = await find(LOAN, "2026-03-03");
    const cardIn = await find(CARD_IN);
    const cardOut = await find(CARD_OUT);
    const may5 = await find(LOAN, "2026-05-04");
    const unlink = (transactionId: number, withTransactionId: number) => unlinkTransfer(h.db, { transactionId, withTransactionId });
    // The mistake is corrected and matching has run again, as after an import.
    await unlink(may5.id, cardIn.id);
    expect(await linkTransfers(h.db)).toBe(1);
    expect(await refusal(unlink(loan.id, cardIn.id))).toBe("this transaction is not part of a transfer");
    expect(await refusal(unlink(999_999, cardIn.id))).toBe("this transaction is not part of a transfer");
    // A page still showing the old pairing: the card credit is paired with the real payment now, and that pair is left alone.
    expect(await refusal(unlink(cardIn.id, may5.id))).toBe("this pair has changed; reload the page");
    expect(await refusal(unlink(cardIn.id, cardIn.id))).toBe("this pair has changed; reload the page");
    expect(await find(CARD_IN)).toMatchObject({ transferKind: "card_payment", transferWith: cardOut.id });
    // An id no row could have, and anything that is not an id, is refused before the database is asked.
    await expect(unlink(3_000_000_000, cardIn.id)).rejects.toThrow(/too_big|2147483647/i);
    await expect(linkTransfer(h.db, { transactionId: loan.id, otherTransactionId: 3_000_000_000 })).rejects.toThrow(/too_big|2147483647/i);
    await expect(unlinkTransfer(h.db, { transactionId: cardIn.id, withTransactionId: cardOut.id, amountCents: 1 } as never)).rejects.toThrow();
    expect(await find(CARD_IN)).toMatchObject({ transferWith: cardOut.id });
  });
});

describe("two transactions the matcher missed can be linked", () => {
  freshDatabase();

  it("linking takes both out of cashflow; undo puts both back; the bank's record never changes", async () => {
    const bankBefore = await bank();
    const out = await find(WIRE_OUT);
    const inn = await find(WIRE_IN);
    expect(out.transferKind).toBeNull();
    const june = async () => computeCashflow(await txs(), accts, ["2026-06"])[0]!;
    const before = await june();

    // Given in the other order: which is the outgoing side is worked out from the amounts.
    const { correctionId, kind } = await linkTransfer(h.db, { transactionId: inn.id, otherTransactionId: out.id });
    expect(kind).toBe("transfer");
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: "transfer", transferWith: inn.id });
    expect(await find(WIRE_IN)).toMatchObject({ transferKind: "transfer", transferWith: out.id });
    const after = await june();
    expect(after.spendingCents).toBe(before.spendingCents - 20_000);
    expect(after.incomeCents).toBe(before.incomeCents - 20_000);
    expect((await listCorrections(h.db))[0]).toMatchObject({ summary: `Linked as an own-account transfer: ${WIRE_OUT} and ${WIRE_IN}` });

    await undoCorrection(h.db, correctionId);
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: null, transferWith: null });
    expect(await june()).toEqual(before);
    expect(await bank()).toEqual(bankBefore);
  });

  it("a transfer correction cannot be undone over a later one on the same transactions", async () => {
    const out = await find(WIRE_OUT);
    const inn = await find(WIRE_IN);
    const later = "a later correction changed the same transactions; undo that one first";
    const linked = await linkTransfer(h.db, { transactionId: out.id, otherTransactionId: inn.id });
    const unlinked = await unlinkTransfer(h.db, { transactionId: out.id, withTransactionId: inn.id });
    expect(await refusal(undoCorrection(h.db, linked.correctionId))).toBe(later);

    // Linked by hand again and unlinked again. Both sides are free, yet the first
    // "not a transfer" must not be undone while the second still stands: that
    // would link the pair and drop the exclusion under it.
    const relinked = await linkTransfer(h.db, { transactionId: out.id, otherTransactionId: inn.id });
    const unlinkedAgain = await unlinkTransfer(h.db, { transactionId: inn.id, withTransactionId: out.id });
    const state = async () => [await links(), await exclusions()];
    const before = await state();
    expect(await refusal(undoCorrection(h.db, unlinked.correctionId))).toBe(later);
    expect(await refusal(undoCorrection(h.db, relinked.correctionId))).toBe(later);
    expect(await state()).toEqual(before);
    expect(before[1]).toContainEqual({ outTransactionId: out.id, inTransactionId: inn.id });

    await undoCorrection(h.db, unlinkedAgain.correctionId);
    await undoCorrection(h.db, relinked.correctionId);
    await undoCorrection(h.db, unlinked.correctionId);
    await undoCorrection(h.db, linked.correctionId);
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: null });
    expect((await exclusions()).some((e) => e.outTransactionId === out.id)).toBe(false);
  });

  it("undoing a second 'not a transfer' on the same pair leaves the first one in force", async () => {
    const out = await find(WIRE_OUT);
    const inn = await find(WIRE_IN);
    const pair = { transactionId: out.id, otherTransactionId: inn.id };
    const excluded = async () => (await exclusions()).some((e) => e.outTransactionId === out.id && e.inTransactionId === inn.id);
    const first = [await linkTransfer(h.db, pair), await unlinkTransfer(h.db, { transactionId: out.id, withTransactionId: inn.id })];
    const second = [await linkTransfer(h.db, pair), await unlinkTransfer(h.db, { transactionId: inn.id, withTransactionId: out.id })];
    expect(await excluded()).toBe(true);
    await undoCorrection(h.db, second[1]!.correctionId);
    await undoCorrection(h.db, second[0]!.correctionId);
    // The first choice still stands, so matching must still leave the pair alone.
    expect(await excluded()).toBe(true);
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: null });
    await undoCorrection(h.db, first[1]!.correctionId);
    await undoCorrection(h.db, first[0]!.correctionId);
    expect(await excluded()).toBe(false);
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: null });
  });

  it("refuses pairs that cannot be one move of money", async () => {
    const out = await find(WIRE_OUT);
    const inn = await find(WIRE_IN);
    const loan = await find(LOAN, "2026-03-03");
    const odd = await find("INTEREST ADJ");
    const cardIn = await find(CARD_IN);
    const link = (a: number, b: number) => refusal(linkTransfer(h.db, { transactionId: a, otherTransactionId: b }));
    expect(await link(out.id, out.id)).toBe("a transaction cannot be paired with itself");
    expect(await link(out.id, 999_999)).toBe("transaction not found");
    expect(await link(out.id, loan.id)).toBe("both transactions are in the same account");
    expect(await link(inn.id, odd.id)).toBe("both transactions are in the same account");
    expect(await link(out.id, odd.id)).toBe("the two amounts are not the same");
    expect(await link(out.id, cardIn.id)).toBe("one of these is already part of a transfer");
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: null });
  });
});

describe("after 'not a transfer' (#29)", () => {
  freshDatabase();

  it("the rejected partner is not offered again; the freed side is offered its likely real other side and stays unpaired until a person links it", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const june = await find(LOAN, "2026-06-03");
    const cardIn = await find(CARD_IN);
    const cardOut = await find(CARD_OUT);
    expect(cardIn.notTransferWith).toEqual([]);
    // While the card credit is paired, the real payment has nothing to be linked to.
    expect(await offered(cardOut.id)).toEqual([]);

    const { correctionId } = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    expect(await find(CARD_IN)).toMatchObject({ transferKind: null, notTransferWith: [loan.id] });
    expect(await find(LOAN, "2026-05-04")).toMatchObject({ transferKind: null, notTransferWith: [cardIn.id] });
    // The loan payment a day before is the nearest by date, and is the one just rejected: it is left out.
    // The real payment comes first, then June's loan payment, which is within a month.
    expect(await offered(cardIn.id)).toEqual([cardOut.id, june.id]);
    expect(await offered(loan.id)).toEqual([]);
    expect(await offered(cardOut.id)).toEqual([cardIn.id]);
    // Unlinking does not run matching (decided, #29): nothing was paired for the person, and nothing new needs undoing.
    expect(await links()).toEqual([]);
    expect(await listCorrections(h.db)).toHaveLength(1);

    // Linked by hand to the side that was offered first, May reads correctly without waiting for an import.
    await linkTransfer(h.db, { transactionId: cardIn.id, otherTransactionId: (await offered(cardIn.id))[0]! });
    expect(await find(CARD_IN)).toMatchObject({ transferKind: "card_payment", transferWith: cardOut.id });
    expect((await may()).spendingCents).toBe(35_000);
    expect(computeCashflow(await txs(), accts, ["2026-05"])[0]!.spendingCents).toBe(35_000);
    expect(correctionId).toBeGreaterThan(0);
  });

  it("undoing it puts the partner back among those that may be offered", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const { correctionId } = await unlinkTransfer(h.db, { transactionId: cardIn.id, withTransactionId: loan.id });
    await undoCorrection(h.db, correctionId);
    expect(await find(CARD_IN)).toMatchObject({ transferWith: loan.id, notTransferWith: [] });
    expect(await find(LOAN, "2026-05-04")).toMatchObject({ notTransferWith: [] });
  });

  it("undo is refused once either side is named as income, spending or a debt payment, and allowed again when that name is cleared", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const unlinked = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    const state = async () => [await links(), await exclusions()];
    const standing = await state();

    // Named as a transfer, either side may still be paired, so undo is not refused for that...
    const asTransfer = await correctTransaction(h.db, { transactionId: cardIn.id, readableName: "Card payment received", categoryId: "card-payment" });
    // ...but a loan payment is never one side of a transfer, so the pair must not come back and take it out of debt payments.
    const named = await correctTransaction(h.db, { transactionId: loan.id, readableName: "Car loan", categoryId: "loan-payment" });
    expect(await refusal(undoCorrection(h.db, unlinked.correctionId))).toBe(NAMED_SINCE);
    expect(NAMED_SINCE).toBe(
      "one of these has since been named as income, spending or a debt payment, so it would not be paired as a transfer; clear that name and category first by undoing that correction, or link these two by hand",
    );
    expect(await state()).toEqual(standing);
    expect((await listCorrections(h.db)).find((c) => c.id === unlinked.correctionId)!.undoneAt).toBeNull();
    // The payment the person named is still a debt payment in May.
    expect(await may()).toMatchObject({ debtPaymentsCents: 35_000, spendingCents: 35_000 });

    // The same from the incoming side: a credit named as income.
    await undoCorrection(h.db, named.correctionId);
    const income = await correctTransaction(h.db, { transactionId: cardIn.id, readableName: "Refund", categoryId: "other-income" });
    expect(await refusal(undoCorrection(h.db, unlinked.correctionId))).toBe(NAMED_SINCE);
    for (const categoryId of ["groceries", "salary", "loan-payment"] as const) {
      const c = await correctTransaction(h.db, { transactionId: loan.id, readableName: "x", categoryId });
      expect(await refusal(undoCorrection(h.db, unlinked.correctionId)), categoryId).toBe(NAMED_SINCE);
      await undoCorrection(h.db, c.correctionId);
    }

    // Cleared, the unlink can be undone.
    await undoCorrection(h.db, income.correctionId);
    await undoCorrection(h.db, unlinked.correctionId);
    expect(await find(LOAN, "2026-05-04")).toMatchObject({ transferKind: "card_payment", transferWith: cardIn.id });
    expect(asTransfer.correctionId).toBeLessThan(named.correctionId);
  });

  it("a hand link is the way round that refusal: the named pair can still be linked on purpose", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const unlinked = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    await correctTransaction(h.db, { transactionId: loan.id, readableName: "Car loan", categoryId: "loan-payment" });
    expect(await refusal(undoCorrection(h.db, unlinked.correctionId))).toBe(NAMED_SINCE);
    const byHand = await linkTransfer(h.db, { transactionId: loan.id, otherTransactionId: cardIn.id });
    expect(await find(CARD_IN)).toMatchObject({ transferKind: "card_payment", transferWith: loan.id });

    // That pair was made with the name already in place. Unlinking it can be undone: nothing was named since.
    const again = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    await undoCorrection(h.db, again.correctionId);
    expect(await find(CARD_IN)).toMatchObject({ transferWith: loan.id });
    // Only the side named before is let through; the other side named since still refuses.
    const third = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    const income = await correctTransaction(h.db, { transactionId: cardIn.id, readableName: "Refund", categoryId: "other-income" });
    expect(await refusal(undoCorrection(h.db, third.correctionId))).toBe(NAMED_SINCE);
    await undoCorrection(h.db, income.correctionId);
    await undoCorrection(h.db, third.correctionId);
    expect(byHand.kind).toBe("card_payment");
  });
});

describe("two requests at once (#29)", () => {
  freshDatabase();
  const correctionCount = async () => (await h.db.select().from(corrections)).length;

  it("a second 'not a transfer' that read the link before the first removed it records nothing", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const [link] = await h.db.select().from(transferLinks);
    await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    const before = [await correctionCount(), await exclusions(), await links()];
    // The second request still sees the link the first has already removed.
    expect(await refusal(unlinkTransfer(withStaleLinks(h.db, [link]), { transactionId: cardIn.id, withTransactionId: loan.id }))).toBe("this transaction is not part of a transfer");
    expect([await correctionCount(), await exclusions(), await links()]).toEqual(before);
    expect(before[0]).toBe(1);
  });

  it("a hand link that loses to another is refused as already part of a transfer, not with a general error", async () => {
    const out = await find(WIRE_OUT);
    const inn = await find(WIRE_IN);
    const first = await linkTransfer(h.db, { transactionId: out.id, otherTransactionId: inn.id });
    const before = [await correctionCount(), await links()];
    // The second request checked before the first committed, so it saw neither side linked.
    expect(await refusal(linkTransfer(withStaleLinks(h.db, []), { transactionId: inn.id, otherTransactionId: out.id }))).toBe(ALREADY_LINKED);
    expect(ALREADY_LINKED).toBe("one of these is already part of a transfer");
    expect([await correctionCount(), await links()]).toEqual(before);
    expect(first.correctionId).toBe(1);
  });

  it("undoing an unlink loses to a pairing made in the same moment, and stays not undone", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const cardOut = await find(CARD_OUT);
    const { correctionId } = await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    // Matching, as during an import, pairs the card credit with the real payment.
    expect(await linkTransfers(h.db)).toBe(1);
    // The undo checked before that, and saw both sides free.
    expect(await refusal(undoCorrection(withStaleLinks(h.db, []), correctionId))).toBe(ALREADY_LINKED);
    expect(await links()).toEqual([[cardOut.id, cardIn.id, "card_payment"]]);
    expect(await exclusions()).toEqual([{ outTransactionId: loan.id, inTransactionId: cardIn.id }]);
    expect((await listCorrections(h.db))[0]).toMatchObject({ id: correctionId, undoneAt: null });
  });

  it("matching that loses a pair to a hand link made meanwhile keeps the hand link, links the rest, and counts only what it linked", async () => {
    const loan = await find(LOAN, "2026-05-04");
    const cardIn = await find(CARD_IN);
    const cardOut = await find(CARD_OUT);
    await unlinkTransfer(h.db, { transactionId: loan.id, withTransactionId: cardIn.id });
    // A second move of money that matching will pair, put in without running matching.
    const [a, b] = await h.db
      .insert(bankTransactions)
      .values([
        { accountId: "sav", externalId: "race-1", postedOn: "2026-06-12", amountCents: -5_000, originalDescription: "TO CHECKING" },
        { accountId: "chk", externalId: "race-2", postedOn: "2026-06-13", amountCents: 5_000, originalDescription: "FROM SAVINGS" },
      ])
      .returning({ id: bankTransactions.id });
    // The person links the card payment by hand...
    await linkTransfer(h.db, { transactionId: cardOut.id, otherTransactionId: cardIn.id });
    // ...while matching, which read the links before that, still believes both sides are free and pairs them itself.
    expect(await linkTransfers(withStaleLinks(h.db, []))).toBe(1);
    expect(await links()).toEqual([
      [cardOut.id, cardIn.id, "card_payment"],
      [a!.id, b!.id, "transfer"],
    ]);
  });

  it("an undo locks its correction's row, and of two undos of one correction exactly one acts", async () => {
    const out = await find(WIRE_OUT);
    const inn = await find(WIRE_IN);
    const { correctionId } = await linkTransfer(h.db, { transactionId: out.id, otherTransactionId: inn.id });
    // The test database has one connection, so the two undos below run one after the other and would pass without
    // the lock. What can be checked here is that the lock is asked for; on Postgres it is what makes the second wait.
    const locks: string[] = [];
    const db = notingLocks(h.db, locks);
    const results = await Promise.allSettled([undoCorrection(db, correctionId), undoCorrection(db, correctionId)]);
    expect(results.map((r) => (r.status === "fulfilled" ? "undone" : (r.reason as Error).message)).sort()).toEqual(["already undone", "undone"]);
    expect(locks).toEqual(["update", "update"]);
    expect(await links()).toHaveLength(1);
    expect(await find(WIRE_OUT)).toMatchObject({ transferKind: null });
  });
});

describe("the rules behind both", () => {
  const kindOf = (id: string): AccountKind => (id === "chk" || id === "sav" ? "deposit" : id === "card" ? "card" : id === "brk" ? "investment" : "other");
  const c = (id: number, accountId: string, postedOn: string, amountCents: number, transferKind: string | null = null, categoryId: string | null = null) => ({ id, accountId, postedOn, amountCents, transferKind, categoryId });

  it("matching skips an excluded pair but still pairs either side with something else", () => {
    const candidates = [c(1, "chk", "2026-05-04", -35_000), c(2, "chk", "2026-05-02", -35_000), c(3, "card", "2026-05-05", 35_000)];
    expect(matchTransfers(candidates, kindOf)).toEqual([{ outTransactionId: 1, inTransactionId: 3, kind: "card_payment" }]);
    expect(matchTransfers(candidates, kindOf, (o, i) => o === 1 && i === 3)).toEqual([{ outTransactionId: 2, inTransactionId: 3, kind: "card_payment" }]);
  });

  it("a pair made by hand may be any distance apart and may leave an investment account, and is named by where the money lands", () => {
    expect(pairByHand(c(1, "brk", "2026-01-01", -500), c(2, "chk", "2026-03-01", 500), kindOf)).toEqual({ outTransactionId: 1, inTransactionId: 2, kind: "transfer" });
    expect(pairByHand(c(2, "brk", "2026-03-01", 500), c(1, "chk", "2026-01-01", -500), kindOf)).toEqual({ outTransactionId: 1, inTransactionId: 2, kind: "contribution" });
    expect(pairByHand(c(1, "chk", "2026-01-01", -500), c(2, "sav", "2026-01-01", -500), kindOf)).toBe("a transfer is money out of one account and into another");
    expect(pairByHand(c(1, "chk", "2026-01-01", -500), c(2, "loan", "2026-01-01", 500), kindOf)).toBe("only bank, card and investment accounts take part in transfers");
    // A card purchase and a reimbursement of the same amount are not a transfer, as in matching.
    expect(pairByHand(c(1, "card", "2026-01-01", -500), c(2, "chk", "2026-01-03", 500), kindOf)).toBe("money leaving a card is a purchase, not a transfer");
  });

  it("offers as the other side only unlinked transactions of the same amount the other way, in another account, within a month, nearest first", () => {
    const tx = c(1, "chk", "2026-06-01", -20_000);
    const all = [
      tx,
      c(2, "sav", "2026-06-10", 20_000),
      c(3, "sav", "2026-05-29", 20_000),
      c(4, "sav", "2026-06-02", 20_000, "transfer"), // already part of a transfer
      c(5, "chk", "2026-06-01", 20_000), // same account
      c(6, "sav", "2026-06-02", 20_001), // not the same amount
      c(7, "sav", "2026-07-15", 20_000), // more than a month away
      c(8, "sav", "2026-06-02", -20_000), // the same direction
      c(9, "sav", "2026-06-01", 20_000, null, "salary"), // already named as income
      c(10, "sav", "2026-06-12", 20_000, null, "transfer"), // named as a transfer: still offered
    ];
    expect(linkCandidates(tx, all, kindOf).map((o) => o.id)).toEqual([3, 2, 10]);
    expect(linkCandidates({ ...tx, transferKind: "transfer" }, all, kindOf)).toEqual([]);
    expect(linkCandidates({ ...tx, categoryId: "groceries" }, all, kindOf)).toEqual([]);
    // Every one offered is a pair the server accepts; a card purchase is offered nothing.
    for (const o of linkCandidates(tx, all, kindOf)) expect(typeof pairByHand(tx, o, kindOf)).toBe("object");
    expect(linkCandidates(c(20, "card", "2026-06-01", -20_000), all, kindOf)).toEqual([]);
    // One the person has said is not its other side is left out, and the next nearest takes its place.
    expect(linkCandidates<typeof tx & { notTransferWith?: readonly number[] }>({ ...tx, notTransferWith: [3] }, all, kindOf).map((o) => o.id)).toEqual([2, 10]);
  });

  it("the amount index holds only unlinked transactions, each amount's in the order given, and offers the same candidates as the whole list", () => {
    const tx = c(1, "chk", "2026-06-01", -20_000);
    // Deliberately not in id or date order.
    const all = [c(7, "sav", "2026-06-20", 20_000), tx, c(3, "sav", "2026-05-29", 20_000), c(4, "sav", "2026-06-02", 20_000, "transfer"), c(9, "sav", "2026-06-03", 500), c(2, "sav", "2026-06-10", 20_000)];
    const index = unlinkedByAmount(all);
    expect([...index.keys()]).toEqual([20_000, -20_000, 500]);
    expect(index.get(20_000)!.map((t) => t.id)).toEqual([7, 3, 2]);
    expect(index.get(20_000)![0]).toBe(all[0]);
    expect(linkCandidates(tx, index.get(20_000)!, kindOf)).toEqual(linkCandidates(tx, all, kindOf));
    expect(linkCandidates(tx, index.get(20_000)!, kindOf).map((o) => o.id)).toEqual([3, 2, 7]);
    // Many of one amount: each is added to its bucket once, not the bucket copied per transaction.
    // Copying would be some five billion element copies here, which takes many seconds; appending takes milliseconds.
    const many = Array.from({ length: 100_000 }, (_, i) => c(i + 1, "sav", "2026-06-01", 100));
    const started = performance.now();
    expect(unlinkedByAmount(many).get(100)).toHaveLength(100_000);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
