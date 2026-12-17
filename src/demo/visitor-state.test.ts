import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { annotations, bankTransactions, corrections, rules } from "@/db/schema";
import { FakeNamingProvider, MerchantListProvider } from "@/naming/provider";
import { correctTransaction, listCorrections, suggestPattern, undoCorrection, type CorrectionInput } from "@/server/corrections";
import { loadLedger } from "@/server/ledger";
import { getBudgets, setBudget } from "@/server/budgets";
import { getRecurring, setRecurringDecision } from "@/server/recurring";
import { getDashboardConfig, saveDashboardConfig } from "@/server/settings";
import { accountKind, linkCandidates, unlinkedByAmount } from "@/ingest/transfers";
import { linkTransfer, NAMED_SINCE, unlinkTransfer } from "@/server/transfers";
import { seedSynthetic } from "@/synthetic/seed";
import {
  budgetForVisitor,
  correctForVisitor,
  decideForVisitor,
  linkForVisitor,
  loadBaseSnapshot,
  newVisitorState,
  saveConfigForVisitor,
  undoForVisitor,
  unlinkForVisitor,
  visitorBudgets,
  visitorConfig,
  visitorCorrections,
  visitorLedger,
  visitorRecurring,
  VISITOR_LIMITS,
  type BaseSnapshot,
  type VisitorState,
} from "./visitor-state";

let h: DbHandle;
let base: BaseSnapshot;
beforeAll(async () => {
  h = await openTestDb();
  await seedSynthetic(h.db);
  base = await loadBaseSnapshot(h.db);
});
afterAll(async () => h.close());

const view = (txs: { id: number; readableName: string | null; categoryId: string | null; status: string | null; transferKind: string | null; transferWith: number | null; notTransferWith: readonly number[] }[]) =>
  txs.map((t) => `${t.id}|${t.readableName}|${t.categoryId}|${t.status}|${t.transferKind}|${t.transferWith}|not with ${t.notTransferWith.join(",")}`);
const idOf = (description: string, nth = 0) => base.ledger.transactions.filter((t) => t.originalDescription === description)[nth]!.id;

async function outcome(p: Promise<unknown> | (() => unknown)) {
  try {
    await (typeof p === "function" ? p() : p);
    return "ok";
  } catch (e) {
    return `error: ${(e as Error).message}`;
  }
}

describe("a visitor's view follows the database version exactly", () => {
  it("the same corrections, rules, transfer changes, undos and refusals give the same names, categories, statuses, transfer pairs and correction list", async () => {
    const visitor = newVisitorState("parity", 0);
    const provider = new FakeNamingProvider();
    const cafe1 = idOf("CORNER BEAN CAFE", 0);
    const cafe2 = idOf("CORNER BEAN CAFE", 1);
    const stall = idOf("SQ *MRKT STALL 7");
    // One card payment: the debit from checking and the credit it was paired with on the card.
    const payOut = base.ledger.transactions.find((t) => t.transferKind === "card_payment" && t.amountCents < 0)!;
    const payIn = payOut.transferWith!;
    // Another card payment, and a loan payment of the same amount that is not part of any transfer:
    // linking that to the card's side makes a pair the snapshot never had.
    const travelOut = base.ledger.transactions.find((t) => t.originalDescription === "SUMMIT CARD SVCS ONLINE PMT" && t.transferKind)!;
    const travelIn = travelOut.transferWith!;
    const other = base.ledger.transactions.find((t) => t.originalDescription === "SUMMIT AUTO FINANCE PMT 2209")!;
    expect(other).toMatchObject({ amountCents: travelOut.amountCents, transferKind: null });
    expect(travelOut.id).not.toBe(payOut.id);
    const steps: ({ correct: CorrectionInput } | { undo: number } | { unlink: [number, number] } | { link: [number, number] })[] = [
      { correct: { transactionId: cafe1, readableName: "Corner Bean", categoryId: "dining" } },
      { correct: { transactionId: stall, readableName: "Market stall", categoryId: "groceries", rule: { pattern: "SQ MRKT STALL", match: "contains" } } },
      // A rule that skips the hand-named cafe1.
      { correct: { transactionId: cafe2, readableName: "Bean Cafe", categoryId: "dining", rule: { pattern: "CORNER BEAN", match: "contains" } } },
      { correct: { transactionId: stall, readableName: "Stall", categoryId: "shopping" } },
      { undo: 2 }, // refused: correction 4 changed the same transaction
      { correct: { transactionId: stall, readableName: "x", categoryId: "fees", rule: { pattern: "NOTHING LIKE IT", match: "contains" } } }, // refused
      { correct: { transactionId: 999_999, readableName: "x", categoryId: "fees" } }, // refused
      { undo: 4 },
      { undo: 4 }, // refused: already undone
      { undo: 2 },
      { undo: 1 },
      { undo: 3 },
      { undo: 77 }, // refused: not found
      { unlink: [payOut.id, cafe1] }, // refused: that is not the other side of this pair
      { unlink: [payOut.id, payIn] }, // correction 5
      { unlink: [payOut.id, payIn] }, // refused: no longer part of a transfer
      { link: [payIn, payOut.id] }, // correction 6, the same pair by hand
      { undo: 5 }, // refused: correction 6 changed the same transactions
      { link: [payOut.id, payIn] }, // refused: already part of a transfer
      { unlink: [payIn, payOut.id] }, // correction 7, asked from the other side
      { undo: 6 }, // refused: correction 7 changed the same transactions
      { link: [payOut.id, cafe1] }, // refused: not one move of money
      { link: [payOut.id, 999_999] }, // refused: not found
      { link: [payOut.id, 3_000_000_000] }, // refused: not an id any transaction could have
      { unlink: [3_000_000_000, payIn] }, // refused the same way
      { undo: 7 },
      { undo: 6 },
      { undo: 5 },
      // Issue #29. Ids no row could have, where the two used to answer differently.
      { correct: { transactionId: 3_000_000_000, readableName: "x", categoryId: "fees" } }, // refused: not an id any transaction could have
      { undo: 3_000_000_000 }, // refused: not found
      // One side linked to a different transaction than the snapshot paired it with.
      { unlink: [travelOut.id, travelIn] }, // correction 8
      { link: [other.id, travelIn] }, // correction 9: a new pair
      { unlink: [travelOut.id, travelIn] }, // refused: the payment is not part of a transfer now
      { link: [travelOut.id, travelIn] }, // refused: the card's side is part of the new pair
      { undo: 8 }, // refused: correction 9 changed the same transactions
      { unlink: [travelIn, other.id] }, // correction 10: the new pair unlinked again
      { undo: 10 },
      { undo: 9 },
      // An unlink is not undone once a side is named in a way matching never pairs.
      { correct: { transactionId: travelOut.id, readableName: "Loan", categoryId: "loan-payment" } }, // correction 11
      { undo: 8 }, // refused: named as a debt payment since
      { undo: 11 },
      { undo: 8 },
    ];

    let n = 0;
    const outcomes: string[] = [];
    for (const step of steps) {
      n++;
      const [fromDb, fromVisitor] =
        "correct" in step
          ? [await outcome(correctTransaction(h.db, step.correct)), await outcome(() => correctForVisitor(base, visitor, step.correct))]
          : "unlink" in step
            ? [
                await outcome(unlinkTransfer(h.db, { transactionId: step.unlink[0], withTransactionId: step.unlink[1] })),
                await outcome(() => unlinkForVisitor(base, visitor, { transactionId: step.unlink[0], withTransactionId: step.unlink[1] })),
              ]
            : "link" in step
              ? [
                  await outcome(linkTransfer(h.db, { transactionId: step.link[0], otherTransactionId: step.link[1] })),
                  await outcome(() => linkForVisitor(base, visitor, { transactionId: step.link[0], otherTransactionId: step.link[1] })),
                ]
              : [await outcome(undoCorrection(h.db, step.undo, provider)), await outcome(undoForVisitor(base, visitor, step.undo, provider))];
      expect(fromVisitor.replace(/^error: \[[\s\S]*$/, "error: invalid input"), `step ${n}`).toBe(fromDb.replace(/^error: \[[\s\S]*$/, "error: invalid input"));
      outcomes.push(fromDb);
      if ("link" in step && step.link[0] === other.id) {
        // The new pair is held as this visitor's own override on both sides, and reads the same as the database's.
        expect(fromVisitor).toBe("ok");
        expect(visitor.links.get(other.id)).toEqual({ transferKind: "card_payment", transferWith: travelIn });
        expect(visitor.links.get(travelIn)).toEqual({ transferKind: "card_payment", transferWith: other.id });
        expect(visitorLedger(base, visitor).transactions.find((t) => t.id === travelIn)).toMatchObject({ transferWith: other.id, notTransferWith: [travelOut.id] });
      }
      expect(view(visitorLedger(base, visitor).transactions), `step ${n}`).toEqual(view((await loadLedger(h.db)).transactions));
      const dbList = (await listCorrections(h.db, 50)).map((c) => [c.id, c.summary, c.undoneAt !== null]);
      expect(visitorCorrections(visitor, 50).map((c) => [c.id, c.summary, c.undoneAt !== null]), `step ${n}`).toEqual(dbList);
    }
    // At least one of each refusal actually happened, so the comparison covered them.
    expect(n).toBe(steps.length);
    // After undoing everything the visitor holds no annotation overrides at all.
    expect(visitor.annotations.size).toBe(0);
    expect(visitor.links.size).toBe(0);
    expect(visitor.rules).toEqual([]);
    // The transfer steps were refused for the reasons their comments give, not merely refused alike.
    const laterFirst = "error: a later correction changed the same transactions; undo that one first";
    expect(outcomes.slice(13, 28).map((o) => (o.startsWith("error: [") ? "error: invalid input" : o))).toEqual([
      "error: this pair has changed; reload the page",
      "ok",
      "error: this transaction is not part of a transfer",
      "ok",
      laterFirst,
      "error: one of these is already part of a transfer",
      "ok",
      laterFirst,
      "error: a transfer is money out of one account and into another",
      "error: transaction not found",
      "error: invalid input",
      "error: invalid input",
      "ok",
      "ok",
      "ok",
    ]);
    expect(outcomes.slice(28).map((o) => (o.startsWith("error: [") ? "error: invalid input" : o))).toEqual([
      "error: invalid input",
      "error: correction not found",
      "ok",
      "ok",
      "error: this transaction is not part of a transfer",
      "error: one of these is already part of a transfer",
      laterFirst,
      "ok",
      "ok",
      "ok",
      "ok",
      `error: ${NAMED_SINCE}`,
      "ok",
      "ok",
    ]);
    expect(visitorCorrections(visitor, 50).filter((c) => c.summary.startsWith("Not a transfer") || c.summary.startsWith("Linked as")).map((c) => c.id)).toEqual([10, 9, 8, 7, 6, 5]);
  });

  // Issue #59: the demo guesses the same way, and a guess is edited and undone the same way for a visitor.
  it("guesses from the merchant list read, change and undo the same for a visitor as in the database", async () => {
    const visitor = newVisitorState("guesses", 0);
    const provider = new MerchantListProvider();
    const guessed = base.ledger.transactions.filter((t) => t.status === "provider");
    expect(guessed.map((t) => t.readableName).sort()).toEqual(["Netflix", "Shake Shack", "Shell", "Target"]);
    const shack = idOf("TST* SHAKE SHACK 1123 BROOKLYN NY");
    const shell = idOf("SHELL OIL 57444812210 SPRINGFIELD IL");
    const steps: CorrectionInput[] = [
      { transactionId: shack, readableName: "Birthday dinner", categoryId: "entertainment" },
      { transactionId: shell, readableName: "Shell station", categoryId: "transport", rule: { pattern: "SHELL OIL", match: "contains" } },
    ];
    const ids: [number, number][] = [];
    for (const input of steps) {
      ids.push([(await correctTransaction(h.db, input)).correctionId, correctForVisitor(base, visitor, input).correctionId]);
      expect(view(visitorLedger(base, visitor).transactions)).toEqual(view((await loadLedger(h.db)).transactions));
    }
    expect(visitorLedger(base, visitor).transactions.find((t) => t.id === shell)).toMatchObject({ readableName: "Shell station", status: "manual" });
    for (const [fromDb, fromVisitor] of ids.reverse()) {
      await undoCorrection(h.db, fromDb, provider);
      await undoForVisitor(base, visitor, fromVisitor, provider);
      expect(view(visitorLedger(base, visitor).transactions)).toEqual(view((await loadLedger(h.db)).transactions));
    }
    expect(view(visitorLedger(base, visitor).transactions.filter((t) => t.status === "provider"))).toEqual(view(guessed));
    expect(visitor.annotations.size).toBe(0);
  });

  it("a category without a name reads the same for a visitor as in the database, and a rule without a name is refused by both", async () => {
    const visitor = newVisitorState("category-only", 0);
    const provider = new FakeNamingProvider();
    const input = { transactionId: idOf("SQ *MRKT STALL 7"), readableName: " ", categoryId: "groceries", rule: null } as const;
    const fromDb = await correctTransaction(h.db, input);
    const fromVisitor = correctForVisitor(base, visitor, input);
    const seen = visitorLedger(base, visitor).transactions;
    expect(view(seen)).toEqual(view((await loadLedger(h.db)).transactions));
    expect(seen.find((t) => t.id === input.transactionId)).toMatchObject({ readableName: null, categoryId: "groceries", status: "manual" });
    expect(visitorCorrections(visitor, 1)[0]!.summary).toBe("SQ *MRKT STALL 7 → Groceries");
    expect((await listCorrections(h.db, 1))[0]!.summary).toBe("SQ *MRKT STALL 7 → Groceries");

    const withRule = { ...input, rule: { pattern: "MRKT STALL", match: "contains" } } as const;
    expect(await outcome(correctTransaction(h.db, withRule))).toBe(await outcome(() => correctForVisitor(base, visitor, withRule)));
    expect(await outcome(() => correctForVisitor(base, visitor, withRule))).toContain("a rule needs a name");

    await undoCorrection(h.db, fromDb.correctionId, provider);
    await undoForVisitor(base, visitor, fromVisitor.correctionId, provider);
    expect(view(visitorLedger(base, visitor).transactions)).toEqual(view((await loadLedger(h.db)).transactions));
  });

  it("a rule made from the suggested pattern names the same transactions for a visitor as in the database, and undoes the same", async () => {
    const visitor = newVisitorState("suggested", 0);
    const provider = new FakeNamingProvider();
    // Each description no seed rule names: card, POS, Square, deposit and fee lines.
    const descriptions = [...new Set(base.ledger.transactions.filter((t) => t.status === "needs_review").map((t) => t.originalDescription))];
    expect(descriptions.length).toBeGreaterThanOrEqual(4);
    for (const description of descriptions) {
      const pattern = suggestPattern(description);
      const input = { transactionId: idOf(description), readableName: `Named ${pattern}`, categoryId: "shopping", rule: { pattern, match: "contains" } } as const;
      const fromDb = await correctTransaction(h.db, input);
      const fromVisitor = correctForVisitor(base, visitor, input);
      expect(fromVisitor.affected, description).toBe(fromDb.affected);
      expect(view(visitorLedger(base, visitor).transactions), description).toEqual(view((await loadLedger(h.db)).transactions));
      expect(visitorCorrections(visitor, 1)[0]!.summary).toBe((await listCorrections(h.db, 1))[0]!.summary);
      await undoCorrection(h.db, fromDb.correctionId, provider);
      await undoForVisitor(base, visitor, fromVisitor.correctionId, provider);
      expect(view(visitorLedger(base, visitor).transactions), description).toEqual(view((await loadLedger(h.db)).transactions));
    }
    expect(visitor.rules).toEqual([]);
  });

  it("a rule limited to one amount names the same transactions for a visitor as in the database, and undoes the same", async () => {
    const visitor = newVisitorState("amount", 0);
    const provider = new FakeNamingProvider();
    const input = { transactionId: idOf("CORNER BEAN CAFE", 0), readableName: "Rent", categoryId: "home", rule: { pattern: "CORNER BEAN", match: "contains", sameAmountOnly: true } } as const;
    const fromDb = await correctTransaction(h.db, input);
    const fromVisitor = correctForVisitor(base, visitor, input);
    expect(fromVisitor.affected).toBe(fromDb.affected);

    const seen = visitorLedger(base, visitor).transactions;
    expect(view(seen)).toEqual(view((await loadLedger(h.db)).transactions));
    const cafes = seen.filter((t) => t.originalDescription === "CORNER BEAN CAFE");
    const amount = base.byId.get(input.transactionId)!.amountCents;
    for (const t of cafes) expect(t.readableName, `${t.amountCents}`).toBe(t.amountCents === amount ? "Rent" : "Corner Bean Cafe");
    expect(cafes.some((t) => t.amountCents !== amount)).toBe(true);
    const summary = visitorCorrections(visitor, 1)[0]!.summary;
    expect(summary).toBe((await listCorrections(h.db, 1))[0]!.summary);
    expect(summary).toContain(`, amount ${(amount / 100).toFixed(2)})`);

    await undoCorrection(h.db, fromDb.correctionId, provider);
    await undoForVisitor(base, visitor, fromVisitor.correctionId, provider);
    expect(view(visitorLedger(base, visitor).transactions)).toEqual(view((await loadLedger(h.db)).transactions));
    expect(visitor.rules).toEqual([]);
  });

  it("after 'not a transfer' a visitor is not offered the rejected partner, and is offered a freed side's other candidates", () => {
    const visitor = newVisitorState("freed", 0);
    const types = new Map(base.ledger.accounts.map((a) => [a.id, a.type]));
    const offered = (id: number) => {
      const all = visitorLedger(base, visitor).transactions;
      const tx = all.find((t) => t.id === id)!;
      return linkCandidates(tx, unlinkedByAmount(all).get(-tx.amountCents) ?? [], (accountId) => accountKind(types.get(accountId) ?? "")).map((o) => o.id);
    };
    // Two monthly moves to savings of the same amount, a month apart.
    const [first, second] = base.ledger.transactions.filter((t) => t.originalDescription === "ONLINE TRANSFER TO SAV XXXX4821").slice(-2);
    expect(second!.amountCents).toBe(first!.amountCents);
    const { correctionId } = unlinkForVisitor(base, visitor, { transactionId: second!.id, withTransactionId: second!.transferWith! });
    // Its only possible other side is the one just rejected.
    expect(offered(second!.id)).toEqual([]);
    expect(visitorLedger(base, visitor).transactions.find((t) => t.id === second!.id)!.notTransferWith).toEqual([second!.transferWith]);
    // With the month before freed too, each is offered the other's former partner, never its own.
    unlinkForVisitor(base, visitor, { transactionId: first!.id, withTransactionId: first!.transferWith! });
    expect(offered(second!.id)).toEqual([first!.transferWith]);
    expect(offered(first!.id)).toEqual([second!.transferWith]);
    // Nothing was paired for the visitor: both stay unlinked until linked by hand.
    expect(visitorLedger(base, visitor).transactions.filter((t) => [first!.id, second!.id].includes(t.id)).map((t) => t.transferKind)).toEqual([null, null]);
    expect(base.byId.get(second!.id)!.notTransferWith).toEqual([]);
    expect(correctionId).toBe(1);
  });

  it("recurring decisions and dashboard configuration match too", async () => {
    const visitor = newVisitorState("parity-2", 0);
    const series = (await getRecurring(h.db, await loadLedger(h.db)))[0]!;
    await setRecurringDecision(h.db, { seriesKey: series.key, decision: "dismissed" });
    decideForVisitor(base, visitor, { seriesKey: series.key, decision: "dismissed" });
    const dbView = (await getRecurring(h.db, await loadLedger(h.db))).map((s) => [s.key, s.decision]);
    expect(visitorRecurring(base, visitor, visitorLedger(base, visitor)).map((s) => [s.key, s.decision])).toEqual(dbView);

    const config = { widgets: [{ id: "cashflow", visible: false }], filter: { accountIds: ["checking"], range: { from: "2026-03", to: "2026-08" } } };
    expect(saveConfigForVisitor(visitor, config)).toEqual(await saveDashboardConfig(h.db, config));
    expect(visitorConfig(base, visitor)).toEqual(await getDashboardConfig(h.db));
  });
});

describe("budgets in the demo", () => {
  it("match the database version step for step, and one visitor's are not another's", async () => {
    const a = newVisitorState("budget-a", 0);
    const b = newVisitorState("budget-b", 0);
    const shared = new Map(base.budgets);
    expect(shared.get("groceries")).toBeGreaterThan(0);
    expect(visitorBudgets(base, undefined)).toEqual(await getBudgets(h.db));
    for (const step of [
      { categoryId: "groceries", monthlyCents: 512_00 },
      { categoryId: "travel", monthlyCents: 75_00 },
      { categoryId: "dining", monthlyCents: null },
      { categoryId: "travel", monthlyCents: null },
    ]) {
      await setBudget(h.db, step);
      budgetForVisitor(base, a, step);
      expect(visitorBudgets(base, a)).toEqual(await getBudgets(h.db));
    }
    expect(visitorBudgets(base, b)).toEqual(shared);
    expect(base.budgets).toEqual(shared);
    // Put back to the shared amount, a visitor holds nothing for it.
    budgetForVisitor(base, a, { categoryId: "groceries", monthlyCents: shared.get("groceries")! });
    expect(a.budgets.has("groceries")).toBe(false);
    expect(() => budgetForVisitor(base, a, { categoryId: "salary", monthlyCents: 100_00 })).toThrow();
    expect(() => budgetForVisitor(base, a, { categoryId: "travel", monthlyCents: -1 })).toThrow();
  });
});

describe("check 1 and 2: visitors do not see each other's changes, and the shared record does not change", () => {
  it("two visitors' corrections, rules, hidden widgets and dismissals stay their own", () => {
    const a = newVisitorState("a", 0);
    const b = newVisitorState("b", 0);
    const stall = idOf("SQ *MRKT STALL 7");
    const series = visitorRecurring(base, undefined, base.ledger).filter((s) => s.status === "active");

    correctForVisitor(base, a, { transactionId: stall, readableName: "A's stall", categoryId: "groceries", rule: { pattern: "SQ MRKT STALL", match: "contains" } });
    decideForVisitor(base, a, { seriesKey: series[0]!.key, decision: "dismissed" });
    saveConfigForVisitor(a, { widgets: [{ id: "net-worth", visible: false }], filter: { accountIds: null, range: null } });
    correctForVisitor(base, b, { transactionId: stall, readableName: "B's stall", categoryId: "dining" });
    decideForVisitor(base, b, { seriesKey: series[1]!.key, decision: "dismissed" });

    const name = (s: VisitorState | undefined) => visitorLedger(base, s).transactions.find((t) => t.id === stall)!.readableName;
    expect([name(a), name(b), name(undefined)]).toEqual(["A's stall", "B's stall", null]);
    const dismissed = (s: VisitorState | undefined) => visitorRecurring(base, s, visitorLedger(base, s)).filter((r) => r.decision === "dismissed").map((r) => r.key);
    expect(dismissed(a)).toEqual([series[0]!.key]);
    expect(dismissed(b)).toEqual([series[1]!.key]);
    expect(dismissed(undefined)).toEqual([]);
    expect(visitorConfig(base, a).widgets.find((w) => w.id === "net-worth")!.visible).toBe(false);
    expect(visitorConfig(base, b).widgets.find((w) => w.id === "net-worth")!.visible).toBe(true);
    expect(visitorCorrections(a).map((c) => c.summary)).toEqual(['SQ *MRKT STALL 7 → A\'s stall (rule: contains "SQ MRKT STALL")']);
    expect(visitorCorrections(b).map((c) => c.summary)).toEqual(["SQ *MRKT STALL 7 → B's stall"]);
  });

  it("the shared snapshot is frozen, and no visitor operation writes to the database", async () => {
    const fresh = await openTestDb();
    try {
      await seedSynthetic(fresh.db);
      const snap = await loadBaseSnapshot(fresh.db);
      const dump = async () => ({
        bank: await fresh.db.select().from(bankTransactions).orderBy(asc(bankTransactions.id)),
        annotations: await fresh.db.select().from(annotations).orderBy(asc(annotations.transactionId)),
        rules: await fresh.db.select().from(rules).orderBy(asc(rules.id)),
        corrections: await fresh.db.select().from(corrections),
      });
      const before = await dump();
      const v = newVisitorState("v", 0);
      const stall = snap.ledger.transactions.find((t) => t.originalDescription === "SQ *MRKT STALL 7")!.id;
      const { correctionId } = correctForVisitor(snap, v, { transactionId: stall, readableName: "Stall", categoryId: "groceries", rule: { pattern: "SQ MRKT", match: "contains" } });
      await undoForVisitor(snap, v, correctionId, new FakeNamingProvider());
      correctForVisitor(snap, v, { transactionId: stall, readableName: "Stall", categoryId: "groceries" });
      expect(await dump()).toEqual(before);
      expect(Object.isFrozen(snap.ledger.transactions[0])).toBe(true);
      expect(() => {
        (snap.ledger.transactions[0] as { amountCents: number }).amountCents = 1;
      }).toThrow();
    } finally {
      await fresh.close();
    }
  });
});

describe("check 3 and 4: what one visitor can hold is bounded", () => {
  it("refuses a correction past the per-visitor limit", () => {
    const v = newVisitorState("many", 0);
    const id = idOf("CORNER BEAN CAFE");
    for (let i = 0; i < VISITOR_LIMITS.corrections; i++) correctForVisitor(base, v, { transactionId: id, readableName: `Name ${i}`, categoryId: "dining" });
    expect(() => correctForVisitor(base, v, { transactionId: id, readableName: "One more", categoryId: "dining" })).toThrow(/Start over/);
  });

  it("refuses free text longer than the existing limits and fields that are not allowed", () => {
    const v = newVisitorState("long", 0);
    const id = idOf("CORNER BEAN CAFE");
    expect(() => correctForVisitor(base, v, { transactionId: id, readableName: "x".repeat(81), categoryId: "dining" })).toThrow();
    expect(() => correctForVisitor(base, v, { transactionId: id, readableName: "ok", categoryId: "dining", rule: { pattern: "C".repeat(101), match: "contains" } })).toThrow();
    expect(() => correctForVisitor(base, v, { transactionId: id, readableName: "ok", categoryId: "dining", amountCents: 1 } as unknown as CorrectionInput)).toThrow();
    expect(() => decideForVisitor(base, v, { seriesKey: "monthly:NOT A SERIES", decision: "dismissed" })).toThrow(/unknown recurring charge/);
    expect(v.corrections).toEqual([]);
    expect(v.decisions.size).toBe(0);
  });
});
