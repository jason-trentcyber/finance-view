"use server";

import { revalidatePath } from "next/cache";
import { getDb } from "@/server/db";
import { correctTransaction, CorrectionError, undoCorrection, type CorrectionInput } from "@/server/corrections";
import { setRecurringDecision } from "@/server/recurring";
import { saveDashboardConfig } from "@/server/settings";

/*
 * Every write the interface can make. None touches the bank's record: the
 * correction schema is strict, and the database rejects any change to it.
 * Nothing here moves money (ADR-0001).
 */

type Result<T = undefined> = { ok: true; value: T } | { ok: false; error: string };

function failure(error: unknown): { ok: false; error: string } {
  if (error instanceof CorrectionError) return { ok: false, error: error.message };
  console.error(error);
  return { ok: false, error: "That could not be saved." };
}

export async function saveConfigAction(config: unknown): Promise<Result> {
  try {
    await saveDashboardConfig(await getDb(), config);
    revalidatePath("/");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}

export async function correctAction(input: CorrectionInput): Promise<Result<{ correctionId: number; affected: number }>> {
  try {
    const r = await correctTransaction(await getDb(), input);
    revalidatePath("/", "layout");
    return { ok: true, value: { correctionId: r.correctionId, affected: r.affected } };
  } catch (e) {
    return failure(e);
  }
}

export async function undoAction(correctionId: number): Promise<Result> {
  try {
    if (!Number.isInteger(correctionId) || correctionId <= 0) return { ok: false, error: "Unknown correction." };
    await undoCorrection(await getDb(), correctionId);
    revalidatePath("/", "layout");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}

export async function recurringDecisionAction(seriesKey: string, decision: "confirmed" | "dismissed" | null): Promise<Result> {
  try {
    await setRecurringDecision(await getDb(), { seriesKey, decision });
    revalidatePath("/", "layout");
    return { ok: true, value: undefined };
  } catch (e) {
    return failure(e);
  }
}
