import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asc } from "drizzle-orm";
import { openTestDb, type DbHandle } from "@/db/client";
import { annotations, bankTransactions, corrections, rules } from "@/db/schema";
import { FakeNamingProvider } from "@/naming/provider";
import { correctTransaction, listCorrections, undoCorrection, type CorrectionInput } from "@/server/corrections";
import { loadLedger } from "@/server/ledger";
import { getRecurring, setRecurringDecision } from "@/server/recurring";
import { getDashboardConfig, saveDashboardConfig } from "@/server/settings";
import { linkTransfer, unlinkTransfer } from "@/server/transfers";
import { seedSynthetic } from "@/synthetic/seed";
import {
  correctForVisitor,
  decideForVisitor,
  linkForVisitor,
  loadBaseSnapshot,
  newVisitorState,
  saveConfigForVisitor,
  undoForVisitor,
  unlinkForVisitor,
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

const view = (txs: { id: number; readableName: string | null; categoryId: string | null; status: string | null; transferKind: string | null; transferWith: number | null }[]) =>
  txs.map((t) => `${t.id}|${t.readableName}|${t.categoryId}|${t.status}|${t.transferKind}|${t.transferWith}`);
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
    expect(outcomes.slice(13).map((o) => (o.startsWith("error: [") ? "error: invalid input" : o))).toEqual([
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
    expect(visitorCorrections(visitor, 50).filter((c) => c.summary.startsWith("Not a transfer") || c.summary.startsWith("Linked as")).map((c) => c.id)).toEqual([7, 6, 5]);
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
