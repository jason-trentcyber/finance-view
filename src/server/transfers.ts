import { and, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db/client";
import { accounts, annotations, bankTransactions, corrections, transferExclusions, transferLinks, type TransferChange } from "@/db/schema";
import { accountKind, namedOutOfTransfers, pairByHand } from "@/ingest/transfers";
import { CorrectionError } from "./errors";

/*
 * Corrections to which transactions are a move between the household's own
 * accounts. A person can say a linked pair is not a transfer, and can link two
 * transactions the matcher missed. Both are recorded as corrections, so they
 * show in the same list and undo the same way. Neither touches the bank's
 * record: only transfer_links and transfer_exclusions change.
 */

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/** A row id as the database holds it, so an id no row could have is refused the same way everywhere. */
export const rowId = z.number().int().positive().max(2_147_483_647);
const id = rowId;
/** `withTransactionId` is the other side the person was looking at, so a stale page cannot unlink a different pair. */
export const unlinkInput = z.object({ transactionId: id, withTransactionId: id }).strict();
export const linkInput = z.object({ transactionId: id, otherTransactionId: id }).strict();

export type UnlinkInput = z.input<typeof unlinkInput>;
export type LinkInput = z.input<typeof linkInput>;

/** Why an unlink cannot be undone once an import has paired a side elsewhere, and what to do instead. Shared with the demo. */
export const RELINKED = "one of these has since been paired with another transaction; mark that pair as not a transfer, then link these two by hand";

/** Why an unlink cannot be undone once a side is named in a way matching never pairs, and what to do instead. Shared with the demo. */
export const NAMED_SINCE =
  "one of these has since been named as income, spending or a debt payment, so it would not be paired as a transfer; clear that name and category first by undoing that correction, or link these two by hand";

/** Two hand links at once, or a link and an import: the one that lost. Shared with the demo. */
export const ALREADY_LINKED = "one of these is already part of a transfer";

const LABEL = { transfer: "an own-account transfer", card_payment: "a card payment", contribution: "a contribution" } as const;

/** The wording of a transfer correction in the corrections list. Shared with the demo so both read the same. */
export function transferSummary(change: Pick<TransferChange, "action" | "kind">, outDescription: string, inDescription: string): string {
  return change.action === "unlink" ? `Not a transfer: ${outDescription} and ${inDescription}` : `Linked as ${LABEL[change.kind]}: ${outDescription} and ${inDescription}`;
}

async function descriptions(tx: Tx, outId: number, inId: number) {
  const rows = await tx
    .select({ id: bankTransactions.id, description: bankTransactions.originalDescription })
    .from(bankTransactions)
    .where(inArray(bankTransactions.id, [outId, inId]));
  const of = (id: number) => rows.find((r) => r.id === id)?.description ?? "";
  return [of(outId), of(inId)] as const;
}

function linksTouching(tx: Tx, ids: readonly number[]) {
  return tx
    .select()
    .from(transferLinks)
    .where(or(inArray(transferLinks.outTransactionId, [...ids]), inArray(transferLinks.inTransactionId, [...ids])));
}

/** Which of these transactions are named in a way matching never pairs: as income, spending or a debt payment. */
async function namedOut(tx: Tx, ids: readonly number[]) {
  const rows = await tx
    .select({ id: annotations.transactionId, categoryId: annotations.categoryId })
    .from(annotations)
    .where(inArray(annotations.transactionId, [...ids]));
  return rows
    .filter((r) => namedOutOfTransfers(r.categoryId))
    .map((r) => r.id)
    .sort((a, b) => a - b);
}

/**
 * Says the pair this transaction belongs to is not a transfer. The link is
 * removed, so both sides count in cashflow by their own categories again, and
 * the pair is remembered so matching never links it again. Either side may
 * still be paired with something else, by the matcher or by hand.
 */
export async function unlinkTransfer(db: Db, raw: UnlinkInput) {
  const { transactionId, withTransactionId } = unlinkInput.parse(raw);
  return db.transaction(async (tx) => {
    const [link] = await linksTouching(tx, [transactionId]);
    if (!link) throw new CorrectionError("this transaction is not part of a transfer");
    const pair = { outTransactionId: link.outTransactionId, inTransactionId: link.inTransactionId };
    if (![pair.outTransactionId, pair.inTransactionId].includes(withTransactionId) || withTransactionId === transactionId) {
      throw new CorrectionError("this pair has changed; reload the page");
    }
    // Two requests at once: the second finds the link already gone and must not record a correction.
    const removed = await tx.delete(transferLinks).where(eq(transferLinks.id, link.id)).returning();
    if (!removed.length) throw new CorrectionError("this transaction is not part of a transfer");
    const added = await tx.insert(transferExclusions).values(pair).onConflictDoNothing().returning();
    const namedBefore = await namedOut(tx, [pair.outTransactionId, pair.inTransactionId]);
    const change: TransferChange = { action: "unlink", ...pair, kind: link.kind, excludedBefore: added.length === 0, ...(namedBefore.length && { namedBefore }) };
    const [correction] = await tx
      .insert(corrections)
      .values({ summary: transferSummary(change, ...(await descriptions(tx, pair.outTransactionId, pair.inTransactionId))), transferChange: change })
      .returning();
    return { correctionId: correction!.id };
  });
}

/**
 * Links two transactions as one move of money between the household's own
 * accounts. The two must be equal and opposite, in different accounts, and
 * neither already part of a transfer.
 */
export async function linkTransfer(db: Db, raw: LinkInput) {
  const { transactionId, otherTransactionId } = linkInput.parse(raw);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: bankTransactions.id, accountId: bankTransactions.accountId, amountCents: bankTransactions.amountCents, type: accounts.type })
      .from(bankTransactions)
      .innerJoin(accounts, eq(accounts.id, bankTransactions.accountId))
      .where(inArray(bankTransactions.id, [transactionId, otherTransactionId]));
    const a = rows.find((r) => r.id === transactionId);
    const b = rows.find((r) => r.id === otherTransactionId);
    if (!a || !b) throw new CorrectionError("transaction not found");
    if ((await linksTouching(tx, [a.id, b.id])).length) throw new CorrectionError(ALREADY_LINKED);
    const types = new Map(rows.map((r) => [r.accountId, r.type]));
    const pair = pairByHand(a, b, (id) => accountKind(types.get(id) ?? ""));
    if (typeof pair === "string") throw new CorrectionError(pair);
    // Two links at once both pass the check above; the unique indexes let one in, and the other is refused by name.
    const added = await tx.insert(transferLinks).values(pair).onConflictDoNothing().returning({ id: transferLinks.id });
    if (!added.length) throw new CorrectionError(ALREADY_LINKED);
    const change: TransferChange = { action: "link", ...pair };
    const [correction] = await tx
      .insert(corrections)
      .values({ summary: transferSummary(change, ...(await descriptions(tx, pair.outTransactionId, pair.inTransactionId))), transferChange: change })
      .returning();
    return { correctionId: correction!.id, kind: pair.kind };
  });
}

/**
 * Reverses a transfer correction inside undoCorrection's transaction. Like
 * any correction, it can be undone only if no later one still in place
 * touched the same transactions. An unlink is also undone only while both
 * sides are still free, since a later import may have paired one of them
 * with something else. So undo never overwrites a later change. Nor does
 * it bring back a pair matching would never make: once either side has been
 * named as income, spending or a debt payment since the unlink, the unlink
 * stands until that name is cleared or the person links the two by hand.
 */
export async function undoTransferChange(tx: Tx, correctionId: number, change: TransferChange) {
  const pair = { outTransactionId: change.outTransactionId, inTransactionId: change.inTransactionId };
  const ids = [pair.outTransactionId, pair.inTransactionId];
  const later = await tx
    .select({ change: corrections.transferChange })
    .from(corrections)
    .where(and(gt(corrections.id, correctionId), isNull(corrections.undoneAt), isNotNull(corrections.transferChange)));
  if (later.some((l) => ids.includes(l.change!.outTransactionId) || ids.includes(l.change!.inTransactionId))) {
    throw new CorrectionError("a later correction changed the same transactions; undo that one first");
  }
  if (change.action === "unlink") {
    // Decided (#29): an unlink a later import has overtaken is final. It is never undone, and its
    // exclusion row stays; the way back is the one the message gives.
    if ((await linksTouching(tx, ids)).length) {
      throw new CorrectionError(RELINKED);
    }
    if ((await namedOut(tx, ids)).some((id) => !change.namedBefore?.includes(id))) throw new CorrectionError(NAMED_SINCE);
    // A hand link or an import may take a side between the check above and here; the unique indexes decide.
    const restored = await tx.insert(transferLinks).values({ ...pair, kind: change.kind }).onConflictDoNothing().returning({ id: transferLinks.id });
    if (!restored.length) throw new CorrectionError(ALREADY_LINKED);
    if (!change.excludedBefore) {
      await tx
        .delete(transferExclusions)
        .where(and(eq(transferExclusions.outTransactionId, pair.outTransactionId), eq(transferExclusions.inTransactionId, pair.inTransactionId)));
    }
    return;
  }
  const removed = await tx
    .delete(transferLinks)
    .where(and(eq(transferLinks.outTransactionId, pair.outTransactionId), eq(transferLinks.inTransactionId, pair.inTransactionId)))
    .returning();
  if (!removed.length) throw new CorrectionError("this pair is no longer linked; undo the later change first");
}
