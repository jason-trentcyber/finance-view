import "server-only";
import { openDb, type Db } from "@/db/client";
import { dbKind, ensureSynthetic } from "@/db/safety";
import { seedSynthetic } from "@/synthetic/seed";

const globalForDb = globalThis as unknown as { __financeViewDb?: Promise<Db> };

/**
 * The application's database, opened once per server process. An empty
 * database gets the synthetic household only with the opt-in (on by default
 * for PGlite, off for DATABASE_URL); otherwise opening it fails with a message
 * saying how to opt in.
 */
export function getDb(): Promise<Db> {
  globalForDb.__financeViewDb ??= (async () => {
    const { db } = await openDb();
    await ensureSynthetic(db, dbKind(), seedSynthetic);
    return db;
  })().catch((error) => {
    globalForDb.__financeViewDb = undefined;
    throw error;
  });
  return globalForDb.__financeViewDb;
}
