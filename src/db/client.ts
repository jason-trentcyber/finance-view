import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { migrate as migratePglite } from "drizzle-orm/pglite/migrator";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import { migrate as migratePostgres } from "drizzle-orm/postgres-js/migrator";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import postgres from "postgres";
import * as schema from "./schema";

export type Db = PgDatabase<PgQueryResultHKT, typeof schema>;

export interface DbHandle {
  db: Db;
  close: () => Promise<void>;
}

const migrationsFolder = path.join(/*turbopackIgnore: true*/ process.cwd(), "drizzle");

/**
 * Opens the database and applies migrations.
 *
 * - `DATABASE_URL` set: a Postgres server through postgres-js.
 * - otherwise: PGlite, Postgres compiled to WASM, in `dir` (default
 *   `PGLITE_DIR` or `.pglite`), or in memory when `dir` is "memory://".
 *
 * Both are Postgres, with the same SQL, migrations and triggers.
 */
export async function openDb(options: { url?: string; dir?: string } = {}): Promise<DbHandle> {
  const url = options.url ?? process.env.DATABASE_URL;
  if (url) {
    const client = postgres(url, { max: 5, onnotice: () => {} });
    const db = drizzlePostgres(client, { schema }) as unknown as Db;
    await migratePostgres(drizzlePostgres(client), { migrationsFolder });
    return { db, close: () => client.end() };
  }
  const dir = options.dir ?? process.env.PGLITE_DIR ?? ".pglite";
  const client = dir === "memory://" ? new PGlite() : new PGlite(path.resolve(/*turbopackIgnore: true*/ dir));
  const pg = drizzlePglite(client, { schema });
  await migratePglite(pg, { migrationsFolder });
  return { db: pg as unknown as Db, close: () => client.close() };
}

/** A fresh in-memory database with migrations applied, for tests. */
export function openTestDb(): Promise<DbHandle> {
  return openDb({ url: "", dir: "memory://" });
}
