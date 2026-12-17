import { asc } from "drizzle-orm";
import type { Db } from "@/db/client";
import { DatabaseSafetyError, isMarkedSynthetic } from "@/db/safety";
import { annotations, recurringDecisions, rules, type TransferChange } from "@/db/schema";
import { budgetInput, getBudgets, type BudgetInput } from "@/server/budgets";
import { dashboardConfigSchema, normalizeConfig, type DashboardConfig } from "@/config/dashboard";
import type { LedgerTransaction } from "@/domain/ledger";
import { accountKind, namedOutOfTransfers, pairByHand } from "@/ingest/transfers";
import type { NamingProvider } from "@/naming/provider";
import { findRule, ruleMatches, type RuleLike } from "@/naming/rules";
import { correctedTo, correctionInput, CorrectionError, RULE_NEEDS_NAME, ruleSummary, type CorrectionInput } from "@/server/corrections";
import { loadLedger, type Ledger } from "@/server/ledger";
import { decisionInput, withDecisions, type RecurringWithDecision } from "@/server/recurring";
import { getDashboardConfig } from "@/server/settings";
import { ALREADY_LINKED, linkInput, NAMED_SINCE, RELINKED, transferSummary, unlinkInput, type LinkInput, type UnlinkInput } from "@/server/transfers";

/*
 * A demo visitor's own changes, kept in memory on top of a shared, read-only
 * snapshot of the synthetic household (ADR-0005).
 *
 * The bank's record, the seed rules and every other visitor's changes live
 * outside a visitor's state, so nothing one visitor does can reach another,
 * and nothing any visitor does reaches the database. The operations here
 * follow the database versions in src/server/corrections.ts, transfers.ts,
 * recurring.ts, budgets.ts and settings.ts step for step; src/demo/visitor-state.test.ts
 * runs the same sequence through both and compares the results.
 */

export type Annotation = Readonly<{
  readableName: string | null;
  categoryId: string | null;
  status: NonNullable<LedgerTransaction["status"]>;
  ruleId: number | null;
}>;

export type Decision = "confirmed" | "dismissed";
type RuleRow = RuleLike & { createdAt: Date };
/** One side of a transfer: what kind of move it is and which transaction is the other side. */
type LinkSide = Readonly<{ transferKind: NonNullable<LedgerTransaction["transferKind"]>; transferWith: number }>;

/** The synthetic household as every visitor first sees it. Loaded once and never changed. */
export interface BaseSnapshot {
  /** The marker the snapshot file carries. Only "synthetic" is ever loaded. */
  dataset: "synthetic";
  ledger: Ledger;
  byId: ReadonlyMap<number, LedgerTransaction>;
  annotations: ReadonlyMap<number, Annotation>;
  rules: readonly RuleRow[];
  decisions: ReadonlyMap<string, Decision>;
  /** Monthly budget per category, in cents. */
  budgets: ReadonlyMap<string, number>;
  config: DashboardConfig;
}

export interface VisitorCorrection {
  id: number;
  createdAt: Date;
  summary: string;
  ruleId: number | null;
  ruleSnapshot: RuleRow | null;
  undoneAt: Date | null;
  /** Each transaction it changed and its readable layer before, or null when it had none. */
  changes: { transactionId: number; before: Annotation | null }[];
  /** Set when the correction unlinked or linked a transfer pair instead. */
  transfer: TransferChange | null;
}

export interface VisitorState {
  readonly id: string;
  lastSeen: number;
  /** Overrides of the base annotations; null means "this visitor's view has none". */
  annotations: Map<number, Annotation | null>;
  /** Overrides of the base transfer links, by transaction; null means "not part of a transfer in this visitor's view". */
  links: Map<number, LinkSide | null>;
  rules: RuleRow[];
  corrections: VisitorCorrection[];
  /** Overrides of the base decisions; null clears one. */
  decisions: Map<string, Decision | null>;
  /** Overrides of the base budgets; null clears one. Bounded by the number of spending categories. */
  budgets: Map<string, number | null>;
  config: DashboardConfig | null;
  nextCorrectionId: number;
  nextRuleId: number;
  /** Size in entries, kept by the store to cap memory. */
  weight: number;
}

/** How much one visitor may hold. Generous for a person, small for a script. */
export const VISITOR_LIMITS = {
  /** Corrections, including undone ones, before the visitor has to start over. */
  corrections: 50,
  /** Entries (changed annotations and transfer links, recorded changes, rules, decisions, budgets) one visitor may hold. */
  weight: 20_000,
} as const;

/** Visitor rule ids start here, well above any seed rule id, so they never collide. */
const FIRST_VISITOR_RULE_ID = 1_000_000;

export function newVisitorState(id: string, now: number): VisitorState {
  return {
    id,
    lastSeen: now,
    annotations: new Map(),
    links: new Map(),
    rules: [],
    corrections: [],
    decisions: new Map(),
    budgets: new Map(),
    config: null,
    nextCorrectionId: 1,
    nextRuleId: FIRST_VISITOR_RULE_ID,
    weight: 1,
  };
}

export function weightOf(state: VisitorState): number {
  return 1 + state.annotations.size + state.links.size + state.rules.length + state.decisions.size + state.budgets.size + state.corrections.reduce((s, c) => s + 1 + c.changes.length, 0);
}

/** The snapshot as plain JSON: what scripts/demo-snapshot.ts writes into the image. */
export interface SnapshotFile {
  dataset: "synthetic";
  ledger: Ledger;
  annotations: [number, Annotation][];
  rules: (RuleLike & { createdAt: string })[];
  decisions: [string, Decision][];
  budgets: [string, number][];
  config: DashboardConfig;
}

/** Reads the household into a snapshot file. Refuses a database that is not marked synthetic. */
export async function readSnapshotFile(db: Db): Promise<SnapshotFile> {
  if (!(await isMarkedSynthetic(db))) throw new DatabaseSafetyError("Demo mode serves only the synthetic household, and this database is not marked synthetic.");
  const [ledger, annotationRows, ruleRows, decisionRows, budgetRows, config] = await Promise.all([
    loadLedger(db),
    db.select().from(annotations).orderBy(asc(annotations.transactionId)),
    db.select().from(rules).orderBy(asc(rules.id)),
    db.select().from(recurringDecisions),
    getBudgets(db),
    getDashboardConfig(db),
  ]);
  return {
    dataset: "synthetic",
    ledger,
    annotations: annotationRows.map((a) => [a.transactionId, { readableName: a.readableName, categoryId: a.categoryId, status: a.status, ruleId: a.ruleId }]),
    rules: ruleRows.map((r) => ({ id: r.id, pattern: r.pattern, match: r.match, readableName: r.readableName, categoryId: r.categoryId, origin: r.origin, createdAt: r.createdAt.toISOString() })),
    decisions: decisionRows.map((d) => [d.seriesKey, d.decision]),
    budgets: [...budgetRows].sort(([a], [b]) => (a < b ? -1 : 1)),
    config,
  };
}

/** The frozen, shared snapshot every visitor starts from. */
export function snapshotFromFile(file: SnapshotFile): BaseSnapshot {
  if (file.dataset !== "synthetic") throw new DatabaseSafetyError("The demo snapshot is not marked as the synthetic household.");
  const ledger = deepFreeze(file.ledger);
  return {
    dataset: file.dataset,
    ledger,
    byId: new Map(ledger.transactions.map((t) => [t.id, t])),
    annotations: new Map(file.annotations.map(([id, a]) => [id, Object.freeze({ ...a })])),
    rules: deepFreeze(file.rules.map((r) => ({ ...r, createdAt: new Date(r.createdAt) }))),
    decisions: new Map(file.decisions),
    budgets: new Map(file.budgets),
    config: deepFreeze(file.config),
  };
}

export async function loadBaseSnapshot(db: Db): Promise<BaseSnapshot> {
  // Through JSON, so tests exercise exactly what the image ships.
  return snapshotFromFile(JSON.parse(JSON.stringify(await readSnapshotFile(db))));
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

function effective(base: BaseSnapshot, state: VisitorState | undefined, transactionId: number): Annotation | null {
  if (state?.annotations.has(transactionId)) return state.annotations.get(transactionId)!;
  return base.annotations.get(transactionId) ?? null;
}

/** Sets this visitor's annotation, storing nothing when it equals the shared one. */
function setAnnotation(base: BaseSnapshot, state: VisitorState, transactionId: number, a: Annotation | null) {
  const shared = base.annotations.get(transactionId) ?? null;
  if (a === shared) state.annotations.delete(transactionId);
  else state.annotations.set(transactionId, a);
}

function effectiveLink(base: BaseSnapshot, state: VisitorState, transactionId: number): LinkSide | null {
  if (state.links.has(transactionId)) return state.links.get(transactionId)!;
  const t = base.byId.get(transactionId);
  return t?.transferKind && t.transferWith !== null ? { transferKind: t.transferKind, transferWith: t.transferWith } : null;
}

/** Sets both sides of a pair in this visitor's view, storing nothing for a side that matches the shared record. */
function setPair(base: BaseSnapshot, state: VisitorState, change: TransferChange, linked: boolean) {
  for (const [id, other] of [
    [change.outTransactionId, change.inTransactionId],
    [change.inTransactionId, change.outTransactionId],
  ] as const) {
    const shared = base.byId.get(id);
    const asShared = linked ? shared?.transferKind === change.kind && shared.transferWith === other : !shared?.transferKind;
    if (asShared) state.links.delete(id);
    else state.links.set(id, linked ? Object.freeze({ transferKind: change.kind, transferWith: other }) : null);
  }
}

// ---- reads ----------------------------------------------------------------

/**
 * The pairs this visitor has said are not a transfer, by each side: every
 * "not a transfer" still in place. The database keeps these as rows in
 * transfer_exclusions; here they are read off the corrections, which comes
 * to the same pairs because a correction is only undone newest first.
 */
function notTransfers(state: VisitorState): Map<number, number[]> {
  const not = new Map<number, number[]>();
  for (const c of state.corrections) {
    if (c.undoneAt || c.transfer?.action !== "unlink") continue;
    for (const [id, other] of [
      [c.transfer.outTransactionId, c.transfer.inTransactionId],
      [c.transfer.inTransactionId, c.transfer.outTransactionId],
    ] as const) {
      const list = not.get(id) ?? [];
      if (!list.includes(other)) not.set(id, [...list, other]);
    }
  }
  return not;
}

export function visitorLedger(base: BaseSnapshot, state: VisitorState | undefined): Ledger {
  if (!state) return base.ledger;
  const not = notTransfers(state);
  if (state.annotations.size === 0 && state.links.size === 0 && not.size === 0) return base.ledger;
  return {
    ...base.ledger,
    transactions: base.ledger.transactions.map((t) => {
      if (!state.annotations.has(t.id) && !state.links.has(t.id) && !not.has(t.id)) return t;
      let out = t;
      if (not.has(t.id)) out = { ...out, notTransferWith: [...new Set([...t.notTransferWith, ...not.get(t.id)!])].sort((a, b) => a - b) };
      if (state.annotations.has(t.id)) {
        const a = state.annotations.get(t.id)!;
        out = { ...out, readableName: a?.readableName ?? null, categoryId: a?.categoryId ?? null, status: a?.status ?? null };
      }
      if (state.links.has(t.id)) {
        const l = state.links.get(t.id)!;
        out = { ...out, transferKind: l?.transferKind ?? null, transferWith: l?.transferWith ?? null };
      }
      return out;
    }),
  };
}

export function visitorConfig(base: BaseSnapshot, state: VisitorState | undefined): DashboardConfig {
  return state?.config ?? base.config;
}

export function visitorRecurring(base: BaseSnapshot, state: VisitorState | undefined, ledger: Ledger): RecurringWithDecision[] {
  const decisions = new Map<string, Decision | null>(base.decisions);
  for (const [k, v] of state?.decisions ?? []) decisions.set(k, v);
  return withDecisions(ledger, decisions);
}

/** The budgets in this visitor's view: the shared ones, with the visitor's own set, changed or cleared on top. */
export function visitorBudgets(base: BaseSnapshot, state: VisitorState | undefined): Map<string, number> {
  const out = new Map(base.budgets);
  for (const [categoryId, cents] of state?.budgets ?? []) {
    if (cents === null) out.delete(categoryId);
    else out.set(categoryId, cents);
  }
  return out;
}

/** The visitor's own corrections, newest first, in the shape the database version returns. */
export function visitorCorrections(state: VisitorState | undefined, limit = 20) {
  return [...(state?.corrections ?? [])]
    .reverse()
    .slice(0, limit)
    .map((c) => ({ id: c.id, createdAt: c.createdAt, summary: c.summary, ruleId: c.ruleId, ruleSnapshot: c.ruleSnapshot, undoneAt: c.undoneAt }));
}

// ---- writes ---------------------------------------------------------------

/** As correctTransaction in src/server/corrections.ts, against this visitor's view. */
export function correctForVisitor(base: BaseSnapshot, state: VisitorState, raw: CorrectionInput, now = new Date()) {
  const input = correctionInput.parse(raw);
  const target = base.byId.get(input.transactionId);
  if (!target) throw new CorrectionError("transaction not found");
  if (state.corrections.length >= VISITOR_LIMITS.corrections) {
    throw new CorrectionError(`This demo keeps up to ${VISITOR_LIMITS.corrections} corrections per visitor. Use Start over to begin again.`);
  }

  if (input.rule && input.readableName === null) throw new CorrectionError(RULE_NEEDS_NAME);
  let rule: RuleRow | null = null;
  let affected: number[] = [target.id];
  if (input.rule) {
    const amountCents = input.rule.sameAmountOnly ? target.amountCents : null;
    if (!ruleMatches({ ...input.rule, amountCents }, target.originalDescription, target.amountCents)) throw new CorrectionError("the rule does not match this transaction");
    rule = Object.freeze({
      id: state.nextRuleId,
      pattern: input.rule.pattern,
      match: input.rule.match,
      amountCents,
      readableName: input.readableName!,
      categoryId: input.categoryId,
      origin: "user" as const,
      createdAt: now,
    });
    affected = base.ledger.transactions
      .filter((t) => t.id === target.id || (effective(base, state, t.id)?.status !== "manual" && ruleMatches(rule!, t.originalDescription, t.amountCents)))
      .map((t) => t.id);
  }
  if (state.weight + 2 * affected.length + 2 > VISITOR_LIMITS.weight) {
    throw new CorrectionError("That rule changes more than this demo keeps for one visitor. Use Start over, or pick a narrower pattern.");
  }

  if (rule) {
    state.rules.push(rule);
    state.nextRuleId++;
  }
  const correction: VisitorCorrection = {
    id: state.nextCorrectionId++,
    createdAt: now,
    summary: `${target.originalDescription} → ${correctedTo(input)}${rule ? ` ${ruleSummary(rule)}` : ""}`,
    ruleId: rule?.id ?? null,
    ruleSnapshot: rule,
    undoneAt: null,
    changes: affected.map((id) => ({ transactionId: id, before: effective(base, state, id) })),
    transfer: null,
  };
  state.corrections.push(correction);

  const manual: Annotation = Object.freeze({ readableName: input.readableName, categoryId: input.categoryId, status: "manual", ruleId: rule?.id ?? null });
  // One shared object for every transaction the rule named: memory per change is a map slot.
  const byRule: Annotation = Object.freeze({ ...manual, status: "rule" });
  for (const id of affected) setAnnotation(base, state, id, id === target.id ? manual : byRule);
  return { correctionId: correction.id, ruleId: rule?.id ?? null, affected: affected.length };
}

function refuseAtLimit(state: VisitorState) {
  if (state.corrections.length >= VISITOR_LIMITS.corrections) {
    throw new CorrectionError(`This demo keeps up to ${VISITOR_LIMITS.corrections} corrections per visitor. Use Start over to begin again.`);
  }
  // A transfer change holds one correction and both sides of the pair.
  if (state.weight + 3 > VISITOR_LIMITS.weight) throw new CorrectionError("That is more than this demo keeps for one visitor. Use Start over to begin again.");
}

function recordTransferChange(base: BaseSnapshot, state: VisitorState, change: TransferChange, now: Date) {
  const correction: VisitorCorrection = {
    id: state.nextCorrectionId++,
    createdAt: now,
    summary: transferSummary(change, base.byId.get(change.outTransactionId)!.originalDescription, base.byId.get(change.inTransactionId)!.originalDescription),
    ruleId: null,
    ruleSnapshot: null,
    undoneAt: null,
    changes: [],
    transfer: change,
  };
  state.corrections.push(correction);
  return correction.id;
}

/**
 * As unlinkTransfer in src/server/transfers.ts, against this visitor's view.
 * The demo imports nothing after its snapshot, so there is no later matching
 * to keep the pair out of and no exclusion row; the correction itself is the
 * record that keeps each side from being offered the other (notTransfers).
 */
export function unlinkForVisitor(base: BaseSnapshot, state: VisitorState, raw: UnlinkInput, now = new Date()) {
  const { transactionId, withTransactionId } = unlinkInput.parse(raw);
  const target = base.byId.get(transactionId);
  const link = target ? effectiveLink(base, state, transactionId) : null;
  if (!target || !link) throw new CorrectionError("this transaction is not part of a transfer");
  if (link.transferWith !== withTransactionId) throw new CorrectionError("this pair has changed; reload the page");
  refuseAtLimit(state);
  const [outTransactionId, inTransactionId] = target.amountCents < 0 ? [transactionId, link.transferWith] : [link.transferWith, transactionId];
  const namedBefore = [outTransactionId, inTransactionId].filter((id) => namedOutOfTransfers(effective(base, state, id)?.categoryId)).sort((a, b) => a - b);
  const change: TransferChange = { action: "unlink", outTransactionId, inTransactionId, kind: link.transferKind, ...(namedBefore.length && { namedBefore }) };
  setPair(base, state, change, false);
  return { correctionId: recordTransferChange(base, state, change, now) };
}

/** As linkTransfer in src/server/transfers.ts, against this visitor's view. */
export function linkForVisitor(base: BaseSnapshot, state: VisitorState, raw: LinkInput, now = new Date()) {
  const { transactionId, otherTransactionId } = linkInput.parse(raw);
  const a = base.byId.get(transactionId);
  const b = base.byId.get(otherTransactionId);
  if (!a || !b) throw new CorrectionError("transaction not found");
  if (effectiveLink(base, state, a.id) || effectiveLink(base, state, b.id)) throw new CorrectionError(ALREADY_LINKED);
  const types = new Map(base.ledger.accounts.map((acct) => [acct.id, acct.type]));
  const pair = pairByHand(a, b, (id) => accountKind(types.get(id) ?? ""));
  if (typeof pair === "string") throw new CorrectionError(pair);
  refuseAtLimit(state);
  const change: TransferChange = { action: "link", ...pair };
  setPair(base, state, change, true);
  return { correctionId: recordTransferChange(base, state, change, now), kind: pair.kind };
}

/** As undoCorrection in src/server/corrections.ts, against this visitor's view. */
export async function undoForVisitor(base: BaseSnapshot, state: VisitorState, correctionId: number, provider: NamingProvider, now = new Date()) {
  const c = state.corrections.find((x) => x.id === correctionId);
  if (!c) throw new CorrectionError("correction not found");
  if (c.undoneAt) throw new CorrectionError("already undone");
  if (c.transfer) {
    const { outTransactionId, inTransactionId } = c.transfer;
    const touches = (t: TransferChange) => [t.outTransactionId, t.inTransactionId].some((id) => id === outTransactionId || id === inTransactionId);
    if (state.corrections.some((l) => !l.undoneAt && l.id > c.id && l.transfer && touches(l.transfer))) {
      throw new CorrectionError("a later correction changed the same transactions; undo that one first");
    }
    if (c.transfer.action === "unlink") {
      // Decided (#29): as in the database version, an unlink overtaken by a later pairing is final.
      if (effectiveLink(base, state, outTransactionId) || effectiveLink(base, state, inTransactionId)) {
        throw new CorrectionError(RELINKED);
      }
      const namedBefore = c.transfer.namedBefore;
      if ([outTransactionId, inTransactionId].some((id) => !namedBefore?.includes(id) && namedOutOfTransfers(effective(base, state, id)?.categoryId))) throw new CorrectionError(NAMED_SINCE);
      setPair(base, state, c.transfer, true);
    } else {
      if (effectiveLink(base, state, outTransactionId)?.transferWith !== inTransactionId) throw new CorrectionError("this pair is no longer linked; undo the later change first");
      setPair(base, state, c.transfer, false);
    }
    c.undoneAt = now;
    return;
  }
  const ids = new Set(c.changes.map((ch) => ch.transactionId));
  const later = state.corrections.some((l) => !l.undoneAt && l.id > c.id && l.changes.some((ch) => ids.has(ch.transactionId)));
  if (later) throw new CorrectionError("a later correction changed the same transactions; undo that one first");

  for (const ch of c.changes) setAnnotation(base, state, ch.transactionId, ch.before);

  let orphaned: number[] = [];
  if (c.ruleId !== null) {
    orphaned = base.ledger.transactions.map((t) => t.id).filter((id) => !ids.has(id) && effective(base, state, id)?.ruleId === c.ruleId);
    for (const id of orphaned) setAnnotation(base, state, id, null);
    state.rules = state.rules.filter((r) => r.id !== c.ruleId);
  }
  c.undoneAt = now;
  if (orphaned.length) await nameForVisitor(base, state, orphaned, provider);
}

/** As nameTransactions in src/ingest/ingest.ts: rules first, then the provider, else the review queue. */
async function nameForVisitor(base: BaseSnapshot, state: VisitorState, transactionIds: readonly number[], provider: NamingProvider) {
  const allRules = [...base.rules, ...state.rules];
  const unmatched: LedgerTransaction[] = [];
  for (const id of transactionIds) {
    if (effective(base, state, id) !== null) continue;
    const t = base.byId.get(id)!;
    const rule = findRule(allRules, t.originalDescription, t.amountCents);
    if (rule) setAnnotation(base, state, id, Object.freeze({ readableName: rule.readableName, categoryId: rule.categoryId, status: "rule", ruleId: rule.id }));
    else unmatched.push(t);
  }
  if (!unmatched.length) return;
  const suggestions = await provider.suggest(unmatched.map((t) => ({ description: t.originalDescription })));
  unmatched.forEach((t, i) => {
    const s = suggestions[i];
    setAnnotation(
      base,
      state,
      t.id,
      Object.freeze(
        s?.confident
          ? { readableName: s.readableName, categoryId: s.categoryId, status: "provider" as const, ruleId: null }
          : { readableName: null, categoryId: null, status: "needs_review" as const, ruleId: null },
      ),
    );
  });
}

/**
 * As setRecurringDecision in src/server/recurring.ts. A demo visitor may only
 * decide on a series that exists in their view, so the number of decisions a
 * visitor can hold is bounded by the household's data.
 */
export function decideForVisitor(base: BaseSnapshot, state: VisitorState, input: { seriesKey: string; decision: Decision | null }) {
  const { seriesKey, decision } = decisionInput.parse(input);
  const ledger = visitorLedger(base, state);
  if (!visitorRecurring(base, state, ledger).some((s) => s.key === seriesKey)) throw new CorrectionError("unknown recurring charge");
  if ((base.decisions.get(seriesKey) ?? null) === decision) state.decisions.delete(seriesKey);
  else state.decisions.set(seriesKey, decision);
}

/** As setBudget in src/server/budgets.ts. Only a spending category is accepted, so a visitor holds a handful of these at most. */
export function budgetForVisitor(base: BaseSnapshot, state: VisitorState, input: BudgetInput) {
  const { categoryId, monthlyCents } = budgetInput.parse(input);
  if ((base.budgets.get(categoryId) ?? null) === monthlyCents) state.budgets.delete(categoryId);
  else state.budgets.set(categoryId, monthlyCents);
}

/** As saveDashboardConfig in src/server/settings.ts. */
export function saveConfigForVisitor(state: VisitorState, input: unknown): DashboardConfig {
  const config = normalizeConfig(dashboardConfigSchema.parse(input));
  state.config = config;
  return config;
}
