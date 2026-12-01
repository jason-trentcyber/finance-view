/**
 * Writes the demo's shared snapshot of the synthetic household (ADR-0005).
 *
 *   npx tsx scripts/demo-snapshot.ts <output.json>
 *
 * Seeds a throwaway in-memory PGlite through the same ingestion path as every
 * other instance, then reads it out. Runs at image build time, so the running
 * demo never starts a database. Refuses DATABASE_URL: the snapshot only ever
 * comes from a database this script just filled with synthetic data.
 */
import { writeFileSync } from "node:fs";
import { openDb } from "../src/db/client";
import { ensureSynthetic } from "../src/db/safety";
import { readSnapshotFile } from "../src/demo/visitor-state";
import { seedSynthetic } from "../src/synthetic/seed";

async function main() {
  const out = process.argv[2];
  if (!out) throw new Error("usage: demo-snapshot.ts <output.json>");
  if (process.env.DATABASE_URL) throw new Error("refused: the demo snapshot is built from a fresh in-memory database, not DATABASE_URL");
  const { db, close } = await openDb({ url: "", dir: "memory://" });
  try {
    await ensureSynthetic(db, "pglite", seedSynthetic, { FV_SEED_SYNTHETIC: "true" });
    const file = await readSnapshotFile(db);
    writeFileSync(out, JSON.stringify(file));
    console.log(`demo snapshot: ${file.ledger.transactions.length} transactions, ${file.ledger.accounts.length} accounts, as of ${file.ledger.today} -> ${out}`);
  } finally {
    await close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
