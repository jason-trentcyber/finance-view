import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { accounts, bankTransactions, transferExclusions, transferLinks } from "@/db/schema";
import { computeCashflow } from "@/domain/cashflow";
import { detectRecurring } from "@/domain/recurring";
import type { LedgerAccount } from "@/domain/ledger";
import { ingest, type IngestionBatch } from "@/ingest/ingest";
import { linkCandidates, matchTransfers, pairByHand, type AccountKind } from "@/ingest/transfers";
import { FakeNamingProvider } from "@/naming/provider";
import { CorrectionError, listCorrections, undoCorrection } from "./corrections";
import { loadAccounts, loadTransactions } from "./ledger";
import { linkTransfer, unlinkTransfer } from "./transfers";

// Issue #5: a wrong transfer pairing can be corrected, and a missed one made.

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

beforeAll(async () => {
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
});
afterAll(async () => h.close());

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

describe("a wrong transfer pairing can be corrected", () => {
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

    // The old pairing cannot come back over the new one.
    expect(await refusal(undoCorrection(h.db, correctionId))).toBe("one of these transactions is part of a transfer again; undo that first");
    expect(await find(CARD_IN)).toMatchObject({ transferWith: cardOut.id });
    expect(await exclusions()).toEqual([{ outTransactionId: loan.id, inTransactionId: cardIn.id }]);
  });

  it("refuses a transaction that is not part of a transfer, and input carrying anything else", async () => {
    const loan = await find(LOAN, "2026-03-03");
    const cardIn = await find(CARD_IN);
    const cardOut = await find(CARD_OUT);
    const unlink = (transactionId: number, withTransactionId: number) => unlinkTransfer(h.db, { transactionId, withTransactionId });
    expect(await refusal(unlink(loan.id, cardIn.id))).toBe("this transaction is not part of a transfer");
    expect(await refusal(unlink(999_999, cardIn.id))).toBe("this transaction is not part of a transfer");
    // A page still showing the old pairing: the card credit is paired with the real payment now, and that pair is left alone.
    const may5 = await find(LOAN, "2026-05-04");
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
  });
});
