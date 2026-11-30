import { rmSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import type { Db } from "./client";
import { householdMeta } from "./schema";

/**
 * Two guards against touching a database that may hold real data.
 *
 * 1. Seeding the synthetic household needs an explicit opt-in. It is on by
 *    default only for PGlite, the local database inside this project
 *    directory. Against DATABASE_URL it is off unless FV_SEED_SYNTHETIC is set,
 *    so an empty database is never filled just because it is empty.
 * 2. Resetting a database named by DATABASE_URL drops its schema, so it is
 *    refused unless the database carries the marker the synthetic seed writes.
 */

export type DbKind = "pglite" | "postgres";

/** The row the seed writes. A database without it is treated as possibly real. */
export const SYNTHETIC_MARKER = { key: "dataset", value: "synthetic" } as const;

export class DatabaseSafetyError extends Error {}

type Env = Readonly<Record<string, string | undefined>>;

export function dbKind(env: Env = process.env, url?: string): DbKind {
  return (url ?? env.DATABASE_URL) ? "postgres" : "pglite";
}

/** FV_SEED_SYNTHETIC=1/true/yes turns seeding on, 0/false/no turns it off; unset means on for PGlite only. */
export function seedingAllowed(kind: DbKind, env: Env = process.env): boolean {
  const v = env.FV_SEED_SYNTHETIC?.trim().toLowerCase();
  if (v === "1" || v === "true" || v === "yes") return true;
  if (v === "0" || v === "false" || v === "no") return false;
  if (v) throw new DatabaseSafetyError(`FV_SEED_SYNTHETIC must be true or false, not "${env.FV_SEED_SYNTHETIC}"`);
  return kind === "pglite";
}

export async function isMarkedSynthetic(db: Db): Promise<boolean> {
  const rows = await db.select().from(householdMeta).where(eq(householdMeta.key, SYNTHETIC_MARKER.key));
  return rows[0]?.value === SYNTHETIC_MARKER.value;
}

export async function hasAnyData(db: Db): Promise<boolean> {
  const r = await db.execute<{ n: number }>(sql`select (select count(*) from accounts) + (select count(*) from household_meta) as n`);
  const rows = (Array.isArray(r) ? r : (r as unknown as { rows: { n: number }[] }).rows) as { n: number | string }[];
  return Number(rows[0]?.n ?? 0) > 0;
}

/**
 * Seeds the synthetic household into an empty database, but only with the
 * opt-in. A database that already has data is left alone either way.
 */
export async function ensureSynthetic(
  db: Db,
  kind: DbKind,
  seed: (db: Db) => Promise<unknown>,
  env: Env = process.env,
): Promise<"seeded" | "present"> {
  if (await hasAnyData(db)) return "present";
  if (!seedingAllowed(kind, env)) {
    throw new DatabaseSafetyError(
      "The database is empty and synthetic seeding is not enabled for it. " +
        "Set FV_SEED_SYNTHETIC=true to load the synthetic household into this database.",
    );
  }
  await seed(db);
  return "seeded";
}

/** Reads the marker straight from a Postgres server, without applying migrations first. */
export async function postgresIsMarkedSynthetic(url: string): Promise<boolean> {
  const client = postgres(url, { max: 1, onnotice: () => {} });
  try {
    const rows = await client`select value from household_meta where key = ${SYNTHETIC_MARKER.key}`;
    return rows[0]?.value === SYNTHETIC_MARKER.value;
  } catch (error) {
    // 42P01: the table does not exist, so nothing marks this database as synthetic.
    if ((error as { code?: string }).code === "42P01") return false;
    throw error;
  } finally {
    await client.end();
  }
}

/**
 * Empties the database so it can be seeded again.
 * - DATABASE_URL: refused unless the database is marked synthetic.
 * - PGlite: removes its directory, which must be inside the project.
 */
export async function resetDatabase(options: { url?: string; dir: string; cwd?: string }) {
  if (options.url) {
    if (!(await postgresIsMarkedSynthetic(options.url))) {
      throw new DatabaseSafetyError(
        "Refusing to reset the database at DATABASE_URL: it is not marked as the synthetic household, so it may hold real data.",
      );
    }
    const client = postgres(options.url, { max: 1, onnotice: () => {} });
    try {
      await client.unsafe("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public;");
    } finally {
      await client.end();
    }
    return;
  }
  const cwd = options.cwd ?? process.cwd();
  const abs = path.resolve(/*turbopackIgnore: true*/ cwd, options.dir);
  if (!abs.startsWith(cwd + path.sep)) throw new DatabaseSafetyError(`Refusing to remove ${abs}: it is outside the project.`);
  rmSync(abs, { recursive: true, force: true });
}
