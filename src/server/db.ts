import "server-only";
import { openDb, type Db } from "@/db/client";
import { dbKind, ensureSynthetic } from "@/db/safety";
import { nameWaitingOnce } from "@/ingest/ingest";
import { defaultNamingProvider } from "@/naming/provider";
import { seedSynthetic } from "@/synthetic/seed";

const globalForDb = globalThis as unknown as { __financeViewDb?: Promise<Db> };

/**
 * The application's database, opened once per server process. An empty
 * database gets the synthetic household only with the opt-in (on by default
 * for PGlite, off for DATABASE_URL); otherwise opening it fails with a message
 * saying how to opt in. Opening it also runs the one-time pass that names
 * waiting transactions from the built-in merchant list.
 */
export function getDb(): Promise<Db> {
  globalForDb.__financeViewDb ??= (async () => {
    const { db } = await openDb();
    await ensureSynthetic(db, dbKind(), seedSynthetic);
    // Transactions that were waiting for review before the merchant list existed get one pass through it (#59).
    // The list only, whatever the instance's settings: opening the database never sends anything (ADR-0013).
    const named = await nameWaitingOnce(db, defaultNamingProvider());
    if (named) console.log(`named ${named} transactions waiting for review from the built-in merchant list, marked as guesses`);
    return db;
  })().catch((error) => {
    globalForDb.__financeViewDb = undefined;
    throw error;
  });
  return globalForDb.__financeViewDb;
}
