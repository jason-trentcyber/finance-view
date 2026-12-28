"use server";

import { revalidatePath } from "next/cache";
import { budgetForVisitor, correctForVisitor, decideForVisitor, linkForVisitor, saveConfigForVisitor, undoForVisitor, unlinkForVisitor } from "@/demo/visitor-state";
import { defaultNamingProvider } from "@/naming/provider";
import { setBudget, type BudgetInput } from "@/server/budgets";
import { refusalToChange } from "@/auth/request";
import { getDb } from "@/server/db";
import { correctTransaction, CorrectionError, undoCorrection, type CorrectionInput } from "@/server/corrections";
import { demoBase, forgetVisitor, isDemo, visitorForWrite, visitorStore } from "@/server/demo";
import { setRecurringDecision } from "@/server/recurring";
import { saveDashboardConfig } from "@/server/settings";
import { linkTransfer, rowId, unlinkTransfer } from "@/server/transfers";

/*
 * Every write the interface can make. None touches the bank's record: the
 * correction schema is strict, and the database rejects any change to it.
 * Nothing here moves money (ADR-0001). In the demo, every write goes to the
 * visitor's own state and none reaches the database (ADR-0005).
 *
 * Every action asks who the request is from, and whether they may change
 * anything, before anything else (ADR-0012, #61): an action can be posted to any
 * path, so the page it sits on protects nothing, and a control hidden from a
 * viewer protects nothing either. src/auth/closed.test.ts and
 * src/auth/viewer.test.ts list the actions themselves and fail on one that does not ask.
 */

type Result<T = undefined> = { ok: true; value: T } | { ok: false; error: string };

function failure(error: unknown): { ok: false; error: string } {
  if (error instanceof CorrectionError) return { ok: false, error: error.message };
  console.error(error);
  return { ok: false, error: "That could not be saved." };
}

/** Runs a demo write against the current visitor's state and re-weighs it afterwards. */
async function asVisitor<T>(write: (base: Awaited<ReturnType<typeof demoBase>>, state: Awaited<ReturnType<typeof visitorForWrite>>) => T | Promise<T>): Promise<T> {
  const base = await demoBase();
  const state = await visitorForWrite();
  try {
    return await write(base, state);
  } finally {
    visitorStore().changed(state);
  }
}

export async function saveConfigAction(config: unknown): Promise<Result> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    if (isDemo()) await asVisitor((_, state) => saveConfigForVisitor(state, config));
    else await saveDashboardConfig(await getDb(), config);
    revalidatePath("/");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}

export async function correctAction(input: CorrectionInput): Promise<Result<{ correctionId: number; affected: number }>> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    const r = isDemo() ? await asVisitor((base, state) => correctForVisitor(base, state, input)) : await correctTransaction(await getDb(), input);
    revalidatePath("/", "layout");
    return { ok: true, value: { correctionId: r.correctionId, affected: r.affected } };
  } catch (e) {
    return failure(e);
  }
}

/** Says the pair this transaction belongs to is not a transfer. */
export async function unlinkTransferAction(transactionId: number, withTransactionId: number): Promise<Result<{ correctionId: number }>> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    const input = { transactionId, withTransactionId };
    const r = isDemo() ? await asVisitor((base, state) => unlinkForVisitor(base, state, input)) : await unlinkTransfer(await getDb(), input);
    revalidatePath("/", "layout");
    return { ok: true, value: { correctionId: r.correctionId } };
  } catch (e) {
    return failure(e);
  }
}

/** Links two transactions the matcher missed as one move between the household's own accounts. */
export async function linkTransferAction(transactionId: number, otherTransactionId: number): Promise<Result<{ correctionId: number }>> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    const input = { transactionId, otherTransactionId };
    const r = isDemo() ? await asVisitor((base, state) => linkForVisitor(base, state, input)) : await linkTransfer(await getDb(), input);
    revalidatePath("/", "layout");
    return { ok: true, value: { correctionId: r.correctionId } };
  } catch (e) {
    return failure(e);
  }
}

export async function undoAction(correctionId: number): Promise<Result> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    if (!rowId.safeParse(correctionId).success) return { ok: false, error: "Unknown correction." };
    if (isDemo()) await asVisitor((base, state) => undoForVisitor(base, state, correctionId, defaultNamingProvider()));
    else await undoCorrection(await getDb(), correctionId);
    revalidatePath("/", "layout");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}

export async function recurringDecisionAction(seriesKey: string, decision: "confirmed" | "dismissed" | null): Promise<Result> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    if (isDemo()) await asVisitor((base, state) => decideForVisitor(base, state, { seriesKey, decision }));
    else await setRecurringDecision(await getDb(), { seriesKey, decision });
    revalidatePath("/", "layout");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}

/** Sets, changes or clears (null) the monthly amount for a spending category. */
export async function setBudgetAction(input: BudgetInput): Promise<Result> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    if (isDemo()) await asVisitor((base, state) => budgetForVisitor(base, state, input));
    else await setBudget(await getDb(), input);
    revalidatePath("/budget");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}

/** Demo only: forgets this visitor's changes at once. */
export async function startOverAction(): Promise<Result> {
  try {
    const refused = await refusalToChange();
    if (refused) return refused;
    if (!isDemo()) return { ok: false, error: "Start over is only available in the demo." };
    await forgetVisitor();
    revalidatePath("/", "layout");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}
