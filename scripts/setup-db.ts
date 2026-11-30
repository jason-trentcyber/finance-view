/**
 * Prepares the database: applies migrations, and loads the synthetic household
 * into an empty database when seeding is enabled. With --reset, empties it first.
 *
 *   npx tsx scripts/setup-db.ts [--reset]
 *
 * Without DATABASE_URL it uses PGlite in PGLITE_DIR (default .pglite), and
 * seeding is on by default. With DATABASE_URL, seeding needs
 * FV_SEED_SYNTHETIC=true, and --reset is refused unless the database is
 * marked as the synthetic household (src/db/safety.ts).
 */
import { openDb } from "../src/db/client";
import { DatabaseSafetyError, dbKind, ensureSynthetic, resetDatabase } from "../src/db/safety";
import { seedSynthetic } from "../src/synthetic/seed";

async function main() {
  const reset = process.argv.includes("--reset");
  const url = process.env.DATABASE_URL || undefined;
  const dir = process.env.PGLITE_DIR ?? ".pglite";
  const where = url ? "DATABASE_URL" : dir;

  if (reset) await resetDatabase({ url, dir });

  const { db, close } = await openDb();
  try {
    let summary = "";
    const outcome = await ensureSynthetic(db, dbKind(), async (d) => {
      const { household, result } = await seedSynthetic(d);
      summary =
        `synthetic household seed ${household.seed}, ${result.inserted} transactions, ${result.transfersLinked} transfers linked, ` +
        `${result.named} named by rules, ${result.needsReview} waiting for review`;
    });
    console.log(outcome === "seeded" ? `database ready (${where}): ${summary}` : `database ready (${where}), already has data`);
  } finally {
    await close();
  }
}

main().catch((error) => {
  if (error instanceof DatabaseSafetyError) {
    console.error(`refused: ${error.message}`);
    process.exit(2);
  }
  console.error(error);
  process.exit(1);
});
