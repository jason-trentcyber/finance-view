import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect } from "@/mcp/testing";
import { dbSource } from "@/mcp/sources";
import { TOOLS } from "@/mcp/tools";
import { seedSynthetic } from "@/synthetic/seed";
import { openDb, type Db } from "./client";
import { openReadOnly, openReadOnlyPglite, openReadOnlyPostgres, type ReadOnlyHandle } from "./read-only";
import { DatabaseSafetyError, ensureSynthetic, isMarkedSynthetic } from "./safety";

/*
 * Check 1 of #80: on the private configuration, every tool runs on a
 * connection where an INSERT, an UPDATE and a DELETE issued directly on that
 * connection are each refused by the database.
 */

/** A write on each kind of table: plain tables a writable connection could change, and the bank record. */
const WRITES = [
  ["INSERT", "insert into household_meta (key, value) values ('mcp-probe', 'x')"],
  ["UPDATE", "update household_meta set value = 'x' where key = 'as_of'"],
  ["DELETE", "delete from household_meta"],
  ["INSERT", "insert into recurring_decisions (series_key, decision) values ('monthly:probe', 'dismissed')"],
  ["UPDATE", "update annotations set readable_name = 'x'"],
  ["DELETE", "delete from rules"],
  ["UPDATE", "update dashboard_settings set filter = '{}'::jsonb"],
  ["DELETE", "delete from transfer_links"],
] as const;

// 42501: permission denied. 25006: cannot execute in a read-only transaction.
const REFUSED = new Set(["42501", "25006"]);

async function refusal(db: Db, statement: string): Promise<string> {
  try {
    await db.execute(sql.raw(statement));
    return "ALLOWED";
  } catch (error) {
    const e = error as { code?: string; cause?: { code?: string } };
    return e.code ?? e.cause?.code ?? `no code: ${(error as Error).message}`;
  }
}

async function everyToolThenWrites(handle: ReadOnlyHandle) {
  const mcp = await connect(dbSource(handle.db));
  // Each tool answers on this connection...
  for (const name of Object.keys(TOOLS)) await mcp.call(name, {});
  await mcp.call("search_transactions", { query: "cafe", page_size: 200 });
  // ...and the same connection refuses every write.
  const results: string[] = [];
  for (const [verb, statement] of WRITES) results.push(`${verb} ${statement.split(" ")[verb === "UPDATE" ? 1 : 2]}: ${await refusal(handle.db, statement)}`);
  await mcp.close();
  return results;
}

describe("check 1, PGlite (the private instance's database): a read-only copy", () => {
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "fv-household-"));
    const h = await openDb({ url: "", dir });
    await ensureSynthetic(h.db, "pglite", seedSynthetic, {});
    await h.close();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("answers every tool on a connection that refuses INSERT, UPDATE and DELETE", async () => {
    const handle = await openReadOnlyPglite(dir);
    try {
      expect(handle.kind).toBe("pglite-copy");
      const results = await everyToolThenWrites(handle);
      console.log(results.join("\n"));
      for (const r of results) expect(REFUSED.has(r.split(": ")[1]!), r).toBe(true);
      for (const verb of ["INSERT", "UPDATE", "DELETE"]) expect(results.some((r) => r.startsWith(verb))).toBe(true);
      // With the read-only transaction lifted, the role still refuses each one.
      await handle.db.execute(sql.raw("set default_transaction_read_only = off"));
      for (const [, statement] of WRITES) expect(await refusal(handle.db, statement), statement).toBe("42501");
    } finally {
      await handle.close();
    }
  });

  it("never opens the household's own directory, and deletes its copy", async () => {
    const handle = await openReadOnlyPglite(dir);
    // Writable only through PGlite's always-superuser session, and then only the copy.
    await handle.db.execute(sql.raw("set role postgres"));
    await handle.db.execute(sql.raw("set default_transaction_read_only = off"));
    await handle.db.execute(sql.raw("delete from household_meta"));
    await handle.close();
    const h = await openDb({ url: "", dir });
    expect(await isMarkedSynthetic(h.db)).toBe(true);
    await h.close();
  });

  it("refuses a directory with no database, and DATABASE_URL without its own read-only URL", async () => {
    await expect(openReadOnlyPglite(path.join(dir, "nothing-here"))).rejects.toThrow(/no database/);
    await expect(openReadOnly({ DATABASE_URL: "postgres://app@localhost/finance" })).rejects.toThrow(DatabaseSafetyError);
  });
});

// A real Postgres server, as in src/db/safety.test.ts. CI provides one.
const url = process.env.TEST_DATABASE_URL;
if (process.env.CI && !url) throw new Error("TEST_DATABASE_URL must be set in CI for the read-only Postgres tests");

describe.skipIf(!url)("check 1, Postgres: a role with SELECT only", () => {
  const suffix = randomBytes(4).toString("hex");
  const database = `fv_mcp_${suffix}`;
  const reader = `fv_mcp_reader_${suffix}`;
  const writer = `fv_mcp_writer_${suffix}`;
  const columnWriter = `fv_mcp_colwriter_${suffix}`;
  const admin = url ? postgres(url, { max: 1, onnotice: () => {} }) : null!;
  const asRole = (role: string) => {
    const u = new URL(url!);
    u.username = role;
    u.password = "read-only-test";
    u.pathname = `/${database}`;
    return u.toString();
  };
  beforeAll(async () => {
    await admin.unsafe(`create database ${database}`);
    const adminUrl = new URL(url!);
    adminUrl.pathname = `/${database}`;
    const h = await openDb({ url: adminUrl.toString() });
    await ensureSynthetic(h.db, "postgres", seedSynthetic, { FV_SEED_SYNTHETIC: "true" });
    await h.close();
    const db = postgres(adminUrl.toString(), { max: 1, onnotice: () => {} });
    await db.unsafe(`
      create role ${reader} login password 'read-only-test';
      grant connect on database ${database} to ${reader};
      grant usage on schema public to ${reader};
      grant select on all tables in schema public to ${reader};
      create role ${writer} login password 'read-only-test';
      grant connect on database ${database} to ${writer};
      grant usage on schema public to ${writer};
      grant select, insert on all tables in schema public to ${writer};
      create role ${columnWriter} login password 'read-only-test';
      grant connect on database ${database} to ${columnWriter};
      grant usage on schema public to ${columnWriter};
      grant select on all tables in schema public to ${columnWriter};
      grant update (readable_name) on annotations to ${columnWriter};
    `);
    await db.end();
  });
  afterAll(async () => {
    await admin.unsafe(`drop database if exists ${database} with (force)`);
    await admin.unsafe(`drop role if exists ${reader}`);
    await admin.unsafe(`drop role if exists ${writer}`);
    await admin.unsafe(`drop role if exists ${columnWriter}`);
    await admin.end();
  });

  it("answers every tool on a connection that refuses INSERT, UPDATE and DELETE, and cannot lift that", async () => {
    const handle = await openReadOnlyPostgres(asRole(reader));
    try {
      const results = await everyToolThenWrites(handle);
      console.log(results.join("\n"));
      for (const r of results) expect(REFUSED.has(r.split(": ")[1]!), r).toBe(true);
      const owner = new URL(url!).username;
      for (const escape of [`set role ${owner}`, `set session authorization ${owner}`, "set default_transaction_read_only = off"]) await refusal(handle.db, escape);
      // A GRANT to itself is answered with a warning and grants nothing.
      await refusal(handle.db, `grant insert on household_meta to ${reader}`);
      expect(await refusal(handle.db, `set role ${owner}`)).toBe("42501");
      expect(await refusal(handle.db, WRITES[0][1])).toBe("42501");
    } finally {
      await handle.close();
    }
  });

  it("refuses to open as a role that can write", async () => {
    await expect(openReadOnlyPostgres(asRole(writer))).rejects.toThrow(/can write to \d+ table/);
    // A write grant on one column is a write grant.
    await expect(openReadOnlyPostgres(asRole(columnWriter))).rejects.toThrow(/can write to 1 table/);
    const u = new URL(url!);
    u.pathname = `/${database}`;
    await expect(openReadOnlyPostgres(u.toString())).rejects.toThrow(DatabaseSafetyError);
  });
});
