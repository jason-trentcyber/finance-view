import "server-only";
import { openDb, type Db } from "@/db/client";
import { isSeeded, seedSynthetic } from "@/synthetic/seed";

const globalForDb = globalThis as unknown as { __financeViewDb?: Promise<Db> };

/**
 * The application's database, opened once per server process. An empty
 * database is filled with the synthetic household; this repository never
 * holds real data.
 */
export function getDb(): Promise<Db> {
  globalForDb.__financeViewDb ??= (async () => {
    const { db } = await openDb();
    if (!(await isSeeded(db))) await seedSynthetic(db);
    return db;
  })().catch((error) => {
    globalForDb.__financeViewDb = undefined;
    throw error;
  });
  return globalForDb.__financeViewDb;
}
