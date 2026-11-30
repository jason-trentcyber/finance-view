/**
 * Prepares the local database: applies migrations and loads the synthetic
 * household if the database is empty. With --reset, starts from nothing.
 *
 *   npx tsx scripts/setup-db.ts [--reset]
 *
 * Without DATABASE_URL it uses PGlite in PGLITE_DIR (default .pglite), so no
 * database server is needed.
 */
import { rmSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { openDb } from "../src/db/client";
import { isSeeded, seedSynthetic } from "../src/synthetic/seed";

async function main() {
  const reset = process.argv.includes("--reset");
  const url = process.env.DATABASE_URL;
  const dir = process.env.PGLITE_DIR ?? ".pglite";

  if (reset) {
    if (url) {
      const sql = postgres(url, { max: 1, onnotice: () => {} });
      await sql.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
      await sql.end();
    } else {
      const abs = path.resolve(dir);
      // Only ever remove the PGlite directory inside this project.
      if (!abs.startsWith(process.cwd() + path.sep)) throw new Error(`refusing to remove ${abs}: outside the project`);
      rmSync(abs, { recursive: true, force: true });
    }
  }

  const { db, close } = await openDb();
  if (await isSeeded(db)) {
    console.log(`database ready (${url ? "DATABASE_URL" : dir}), already seeded`);
  } else {
    const { household, result } = await seedSynthetic(db);
    console.log(
      `database ready (${url ? "DATABASE_URL" : dir}): synthetic household seed ${household.seed}, ` +
        `${result.inserted} transactions, ${result.transfersLinked} transfers linked, ` +
        `${result.named} named by rules, ${result.needsReview} waiting for review`,
    );
  }
  await close();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
