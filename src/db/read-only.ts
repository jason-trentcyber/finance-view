import { cpSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import type { Db } from "./client";
import { DatabaseSafetyError } from "./safety";
import * as schema from "./schema";

/*
 * A connection that cannot write, for the private instance's MCP server
 * (ADR-0008 clause 4, ADR-0010). Read-only by what the connection is, not by
 * which queries the server happens to send.
 *
 * - Postgres (FV_MCP_DATABASE_URL): the URL names a login role the maintainer
 *   created with SELECT only. Before anything is served, the connection checks
 *   that it is not a superuser, holds no role it could switch to, and can
 *   insert, update, delete or truncate nothing; otherwise it refuses to open.
 *   A spike showed such a role cannot lift this itself: SET ROLE, SET SESSION
 *   AUTHORIZATION and GRANT are each refused.
 * - PGlite: the household's directory is never opened. It is copied into a
 *   private temporary directory, a role with SELECT only is set up in the
 *   copy, and the copy is opened as that role with every transaction
 *   read-only. PGlite's session user is always its superuser, so a connection
 *   that sent SET ROLE could undo the role; the copy is what keeps the
 *   household's own database out of reach, and it is deleted on close.
 *
 * Neither path applies migrations or seeds: those write.
 */

export const MCP_READER_ROLE = "fv_mcp_reader";

export interface ReadOnlyHandle {
  db: Db;
  kind: "postgres" | "pglite-copy";
  close: () => Promise<void>;
}

/** Runs on the connection itself: refuses unless it can change nothing. */
async function assertCannotWrite(query: (text: string) => Promise<Record<string, unknown>[]>) {
  const [me] = await query(
    `select current_user as name, r.rolsuper as super, r.rolcreaterole as createrole, r.rolcreatedb as createdb, r.rolbypassrls as bypassrls
       from pg_roles r where r.rolname = current_user`,
  );
  if (!me) throw new DatabaseSafetyError("Could not read the connection's own role.");
  if (me.super || me.createrole || me.createdb || me.bypassrls) {
    throw new DatabaseSafetyError("The MCP connection's role can do more than read (superuser, create role, create database or bypass row security). Use a role granted SELECT only.");
  }
  const memberships = await query(
    `select g.rolname from pg_auth_members m join pg_roles g on g.oid = m.roleid join pg_roles u on u.oid = m.member
      where u.rolname = current_user and g.rolname <> 'pg_read_all_data'`,
  );
  if (memberships.length) throw new DatabaseSafetyError("The MCP connection's role is a member of another role it could switch to. Use a role granted SELECT only.");
  const writable = await query(
    `select c.oid::regclass::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname not like 'pg_toast%'
        and ((c.relkind in ('r', 'p', 'v', 'm', 'f') and (has_table_privilege(c.oid, 'INSERT, UPDATE, DELETE, TRUNCATE') or has_any_column_privilege(c.oid, 'INSERT, UPDATE')))
          or (c.relkind = 'S' and has_sequence_privilege(c.oid, 'UPDATE')))`,
  );
  if (writable.length) throw new DatabaseSafetyError(`The MCP connection's role can write to ${writable.length} table(s). Use a role granted SELECT only.`);
  const creatable = await query(`select nspname from pg_namespace where nspname not in ('pg_catalog', 'information_schema') and nspname not like 'pg_%' and has_schema_privilege(oid, 'CREATE')`);
  if (creatable.length) throw new DatabaseSafetyError("The MCP connection's role can create objects in a schema. Use a role granted SELECT only.");
}

export async function openReadOnlyPostgres(url: string): Promise<ReadOnlyHandle> {
  const client = postgres(url, { max: 1, onnotice: () => {}, connection: { default_transaction_read_only: true } });
  try {
    await assertCannotWrite((text) => client.unsafe(text) as unknown as Promise<Record<string, unknown>[]>);
  } catch (error) {
    await client.end();
    throw error;
  }
  return { db: drizzlePostgres(client, { schema }) as unknown as Db, kind: "postgres", close: () => client.end() };
}

/** The household's PGlite directory, copied and opened as a SELECT-only role. The original is only read by the copy. */
export async function openReadOnlyPglite(dir: string): Promise<ReadOnlyHandle> {
  const source = path.resolve(dir);
  if (!existsSync(path.join(source, "PG_VERSION"))) throw new DatabaseSafetyError("There is no database at the PGlite directory given.");
  const copy = mkdtempSync(path.join(tmpdir(), "fv-mcp-"));
  const remove = () => rmSync(copy, { recursive: true, force: true });
  try {
    cpSync(source, copy, { recursive: true });
    rmSync(path.join(copy, "postmaster.pid"), { force: true });
    const setup = new PGlite(copy);
    await setup.exec(`
      do $$ begin
        if not exists (select 1 from pg_roles where rolname = '${MCP_READER_ROLE}') then create role ${MCP_READER_ROLE} nologin; end if;
      end $$;
      alter role ${MCP_READER_ROLE} nosuperuser nocreatedb nocreaterole nobypassrls;
      revoke all on all tables in schema public from ${MCP_READER_ROLE};
      revoke all on all sequences in schema public from ${MCP_READER_ROLE};
      revoke create on schema public from public;
      revoke create on schema public from ${MCP_READER_ROLE};
      grant usage on schema public to ${MCP_READER_ROLE};
      grant select on all tables in schema public to ${MCP_READER_ROLE};
      alter role ${MCP_READER_ROLE} set default_transaction_read_only = on;
    `);
    await setup.close();
    const client = new PGlite(copy, { username: MCP_READER_ROLE });
    await client.exec("set default_transaction_read_only = on");
    try {
      await assertCannotWrite(async (text) => (await client.query<Record<string, unknown>>(text)).rows);
    } catch (error) {
      await client.close();
      throw error;
    }
    return {
      db: drizzlePglite(client, { schema }) as unknown as Db,
      kind: "pglite-copy",
      close: async () => {
        try {
          await client.close();
        } finally {
          remove();
        }
      },
    };
  } catch (error) {
    remove();
    throw error;
  }
}

/**
 * The private instance's read-only connection. FV_MCP_DATABASE_URL is a
 * Postgres role with SELECT only; never DATABASE_URL, which is the app's own
 * read-write role. Without it, the PGlite directory is copied.
 */
export function openReadOnly(env: Readonly<Record<string, string | undefined>> = process.env): Promise<ReadOnlyHandle> {
  if (env.FV_MCP_DATABASE_URL) return openReadOnlyPostgres(env.FV_MCP_DATABASE_URL);
  if (env.DATABASE_URL) {
    return Promise.reject(new DatabaseSafetyError("DATABASE_URL is set but FV_MCP_DATABASE_URL is not. The MCP server needs its own Postgres role with SELECT only; it never uses the app's."));
  }
  return openReadOnlyPglite(env.PGLITE_DIR ?? ".pglite");
}
