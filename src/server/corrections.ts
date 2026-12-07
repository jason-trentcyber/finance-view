import { and, desc, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { annotations, bankTransactions, correctionChanges, corrections, rules } from "@/db/schema";
import { CATEGORIES, getCategory, type CategoryId } from "@/domain/categories";
import { nameTransactions } from "@/ingest/ingest";
import { defaultNamingProvider, type NamingProvider } from "@/naming/provider";
import { normalizeDescription, ruleMatches } from "@/naming/rules";
import { CorrectionError } from "./errors";
import { rowId, undoTransferChange } from "./transfers";

export { CorrectionError };

type AnnotationRow = typeof annotations.$inferSelect;

const categoryIds = CATEGORIES.map((c) => c.id) as [CategoryId, ...CategoryId[]];

/**
 * What a person can change: the readable name and the category, and whether
 * to make a rule. The schema is strict, so a request that also carries an
 * amount, date, balance or description is refused as a whole. A rule can be
 * limited to the transaction's own amount, which is read from the bank's
 * record here and never taken from the request.
 */
export const correctionInput = z
  .object({
    transactionId: rowId,
    /** Blank means no name: the transaction keeps reading as the bank wrote it and only gets its category. */
    readableName: z
      .string()
      .trim()
      .max(80)
      .transform((s) => (s === "" ? null : s)),
    categoryId: z.enum(categoryIds),
    rule: z
      .object({
        pattern: z.string().trim().min(3).max(100),
        match: z.enum(["contains", "exact"]),
        sameAmountOnly: z.boolean().default(false),
      })
      .strict()
      .nullable()
      .default(null),
  })
  .strict();

export type CorrectionInput = z.input<typeof correctionInput>;

/**
 * Words banks put around the payee that say what kind of transaction it is,
 * not who it is to or from. A suggestion made only of these would name every
 * card purchase or every deposit, so a suggestion has to hold some other word.
 */
export const BOILERPLATE_WORDS: ReadonlySet<string> = new Set([
  "ACH", "ATM", "AUTHORIZED", "CARD", "CHECKCARD", "CO", "CREDIT", "DBT", "DEBIT", "DEPOSIT", "ELECTRONIC", "EXTERNAL", "MOBILE", "ON", "ONLINE", "ORIG",
  "PAYMENT", "PMT", "POS", "PREAUTHORIZED", "PURCHASE", "RECURRING", "REF", "SQ", "TRANSFER", "TST", "TXN", "VISA", "WITHDRAWAL", "XFER",
]);

/**
 * Labelled fields of an ACH line whose value is not the payee: the
 * transaction type, reference numbers, dates, and the account holder's own
 * name. "NAME:" after "CO" ("CO NAME:", "ORIG CO NAME:") is the payee, and so
 * is "CO:".
 */
const NOT_PAYEE_FIELDS: ReadonlySet<string> = new Set(["TYPE", "ID", "NAME", "DES", "DESC", "DESCR", "DATE", "SEC", "TRACE", "EED", "TRN", "INDN", "REF"]);

/** One bank's statement file cuts a description at this many characters, where an aggregator gives it whole. */
export const SHORTENED_DESCRIPTION_LENGTH = 64;

type Word = { text: string; start: number; end: number };

/**
 * A suggested rule pattern: the earliest run of neighbouring words without
 * numbers that holds a word other than the bank's boilerplate, so it names the
 * payee, leaves reference numbers out, and is still in the description when
 * another source shortens it. Words on either side of a number or a field
 * label are never joined, and the pattern is cut from the normalised
 * description itself, so a "contains" rule made from it matches the
 * description it came from. Where a run crosses the first
 * {@link SHORTENED_DESCRIPTION_LENGTH} characters, the words past that point
 * are left out if at least two words other than boilerplate remain before
 * it; one word alone is too likely to be half of a name cut in two. Values of ACH fields
 * that are not the payee are used only when nothing else is left. When
 * nothing fits, the whole description is suggested.
 */
export function suggestPattern(description: string): string {
  const normalized = normalizeDescription(description);
  // What a source that cuts the description short still holds of it; normalising a prefix gives a prefix.
  const limit = normalizeDescription(description.slice(0, SHORTENED_DESCRIPTION_LENGTH)).length;

  const runs: { words: Word[]; notPayee: boolean }[] = [];
  let run: Word[] = [];
  let notPayee = false;
  let previous = "";
  const endRun = () => {
    if (run.length) runs.push({ words: run, notPayee });
    run = [];
  };
  for (const m of normalized.matchAll(/\S+/g)) {
    let text = m[0];
    let start = m.index;
    // A field label, with or without its value after it: "CO:", "NAME:INVENTED". "TRACE#:" is "TRACE :" once normalised.
    const label = /^([A-Z]*):/.exec(text);
    if (label) {
      endRun();
      const field = label[1] || previous;
      notPayee = NOT_PAYEE_FIELDS.has(field) && !(field === "NAME" && previous === "CO");
      text = text.slice(label[0].length);
      start += label[0].length;
    }
    previous = m[0];
    if (!text) continue;
    if (/\d/.test(text)) endRun();
    else run.push({ text, start, end: start + text.length });
  }
  endRun();

  const naming = (words: Word[]) => words.filter((w) => !BOILERPLATE_WORDS.has(w.text)).length;
  const piece = (words: Word[]) => normalized.slice(words[0]!.start, words.at(-1)!.end);
  for (const allowNotPayee of [false, true]) {
    for (const r of runs) {
      if ((r.notPayee && !allowNotPayee) || naming(r.words) === 0) continue;
      const within = r.words.filter((w) => w.end <= limit);
      const words = naming(within) >= 2 ? within : r.words;
      if (piece(words).length >= 3) return piece(words);
    }
  }
  return normalized;
}

export const RULE_NEEDS_NAME = "a rule needs a name";

/** What the list of changes says a transaction was changed to: its name, or its category when it was given no name. */
export function correctedTo(input: { readableName: string | null; categoryId: string }): string {
  return input.readableName ?? getCategory(input.categoryId)?.name ?? input.categoryId;
}

/** How a rule reads in the list of changes. */
export function ruleSummary(rule: { match: string; pattern: string; amountCents?: number | null }): string {
  const amount = rule.amountCents != null ? `, amount ${(rule.amountCents / 100).toFixed(2)}` : "";
  return `(rule: ${rule.match} "${rule.pattern}"${amount})`;
}

/**
 * Corrects a transaction's readable name and category. With a rule, the rule
 * is saved and applied to every existing transaction it matches that a person
 * has not named by hand; ingestion applies it to future transactions. Every
 * annotation it changes is recorded first, so undo can put it back exactly.
 */
export async function correctTransaction(db: Db, raw: CorrectionInput) {
  const input = correctionInput.parse(raw);
  return db.transaction(async (tx) => {
    const [target] = await tx.select().from(bankTransactions).where(eq(bankTransactions.id, input.transactionId));
    if (!target) throw new CorrectionError("transaction not found");
    if (input.rule && input.readableName === null) throw new CorrectionError(RULE_NEEDS_NAME);

    let rule: typeof rules.$inferSelect | null = null;
    let affected: { id: number; description: string }[] = [{ id: target.id, description: target.originalDescription }];
    if (input.rule) {
      const wanted = { pattern: input.rule.pattern, match: input.rule.match, amountCents: input.rule.sameAmountOnly ? target.amountCents : null };
      if (!ruleMatches(wanted, target.originalDescription, target.amountCents)) throw new CorrectionError("the rule does not match this transaction");
      const [inserted] = await tx
        .insert(rules)
        .values({ ...wanted, readableName: input.readableName!, categoryId: input.categoryId, origin: "user" })
        .returning();
      rule = inserted!;
      const all = await tx
        .select({ id: bankTransactions.id, description: bankTransactions.originalDescription, amountCents: bankTransactions.amountCents, status: annotations.status })
        .from(bankTransactions)
        .leftJoin(annotations, eq(annotations.transactionId, bankTransactions.id));
      affected = all.filter((t) => t.id === target.id || (t.status !== "manual" && ruleMatches(wanted, t.description, t.amountCents)));
    }

    const ids = affected.map((a) => a.id);
    const before = new Map<number, AnnotationRow>();
    for (let i = 0; i < ids.length; i += 500) {
      for (const row of await tx.select().from(annotations).where(inArray(annotations.transactionId, ids.slice(i, i + 500)))) before.set(row.transactionId, row);
    }

    const [correction] = await tx
      .insert(corrections)
      .values({
        summary: `${target.originalDescription} → ${correctedTo(input)}${rule ? ` ${ruleSummary(rule)}` : ""}`,
        ruleId: rule?.id ?? null,
        ruleSnapshot: rule,
      })
      .returning();

    const afterRows: AnnotationRow[] = affected.map((a) => ({
      transactionId: a.id,
      readableName: input.readableName,
      categoryId: input.categoryId,
      // The one the person corrected is theirs; the rest were named by their rule.
      status: a.id === target.id ? "manual" : "rule",
      ruleId: rule?.id ?? null,
    }));
    for (let i = 0; i < afterRows.length; i += 500) {
      const chunk = afterRows.slice(i, i + 500);
      await tx.insert(correctionChanges).values(chunk.map((after) => ({ correctionId: correction!.id, transactionId: after.transactionId, before: before.get(after.transactionId) ?? null, after })));
      for (const after of chunk) {
        await tx
          .insert(annotations)
          .values(after)
          .onConflictDoUpdate({ target: annotations.transactionId, set: { readableName: after.readableName, categoryId: after.categoryId, status: after.status, ruleId: after.ruleId } });
      }
    }
    return { correctionId: correction!.id, ruleId: rule?.id ?? null, affected: afterRows.length };
  });
}

/**
 * Undoes a correction: every annotation it changed goes back to exactly what
 * it was, and the rule it created is removed. Transactions that arrived later
 * and were named by that rule are named again without it. A correction can be
 * undone only if no later correction still in place touched the same
 * transactions, since undoing it would silently overwrite that later one.
 */
export async function undoCorrection(db: Db, correctionId: number, provider: NamingProvider = defaultNamingProvider()) {
  // An id no row could have is not found, rather than an error from the database.
  if (!rowId.safeParse(correctionId).success) throw new CorrectionError("correction not found");
  const renamed = await db.transaction(async (tx) => {
    // Locked, so two undos of one correction at once cannot both act on it.
    const [c] = await tx.select().from(corrections).where(eq(corrections.id, correctionId)).for("update");
    if (!c) throw new CorrectionError("correction not found");
    if (c.undoneAt) throw new CorrectionError("already undone");
    if (c.transferChange) {
      await undoTransferChange(tx, c.id, c.transferChange);
      await tx.update(corrections).set({ undoneAt: new Date() }).where(eq(corrections.id, c.id));
      return [];
    }
    const changes = await tx.select().from(correctionChanges).where(eq(correctionChanges.correctionId, c.id));
    const ids = changes.map((ch) => ch.transactionId);

    const later = await tx
      .select({ id: corrections.id, txId: correctionChanges.transactionId })
      .from(corrections)
      .innerJoin(correctionChanges, eq(correctionChanges.correctionId, corrections.id))
      .where(and(isNull(corrections.undoneAt), ne(corrections.id, c.id)));
    if (later.some((l) => l.id > c.id && ids.includes(l.txId))) throw new CorrectionError("a later correction changed the same transactions; undo that one first");

    for (const ch of changes) {
      const before = ch.before as AnnotationRow | null;
      if (before === null) await tx.delete(annotations).where(eq(annotations.transactionId, ch.transactionId));
      else
        await tx
          .update(annotations)
          .set({ readableName: before.readableName, categoryId: before.categoryId, status: before.status, ruleId: before.ruleId })
          .where(eq(annotations.transactionId, ch.transactionId));
    }

    let orphaned: number[] = [];
    if (c.ruleId !== null) {
      // Transactions ingested after the correction and named by this rule.
      const named = await tx.select({ id: annotations.transactionId }).from(annotations).where(eq(annotations.ruleId, c.ruleId));
      orphaned = named.map((n) => n.id).filter((id) => !ids.includes(id));
      if (orphaned.length) await tx.delete(annotations).where(inArray(annotations.transactionId, orphaned));
      await tx.delete(rules).where(eq(rules.id, c.ruleId));
    }
    await tx.update(corrections).set({ undoneAt: new Date() }).where(eq(corrections.id, c.id));
    return orphaned;
  });
  if (renamed.length) await nameTransactions(db, renamed, provider);
}

export async function listCorrections(db: Db, limit = 20) {
  return db.select().from(corrections).orderBy(desc(corrections.id)).limit(limit);
}
