/**
 * The private instance's MCP server, over stdio only (ADR-0008 clause 8).
 * Started by an MCP client on the same machine as the data; never reachable
 * over the network. Off unless FV_MCP_STDIO=true, which is the maintainer's
 * decision, recorded in the instance's own configuration.
 *
 *   FV_MCP_STDIO=true npm run mcp
 *
 * Reads through a connection that cannot write (src/db/read-only.ts): a copy
 * of the PGlite directory, or FV_MCP_DATABASE_URL, a Postgres role with SELECT
 * only. stdout carries the protocol, so everything else goes to stderr.
 */
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { openReadOnly } from "@/db/read-only";
import { createFinanceServer } from "./server";
import { dbSource } from "./sources";

export function mcpStdioEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  const v = env.FV_MCP_STDIO?.trim().toLowerCase();
  if (!v || v === "false" || v === "0" || v === "no") return false;
  if (v === "true" || v === "1" || v === "yes") return true;
  throw new Error(`FV_MCP_STDIO must be true or false, not "${env.FV_MCP_STDIO}"`);
}

/** Serves MCP over this process's stdio until the client closes it. */
export async function runStdio() {
  if (!mcpStdioEnabled()) {
    console.error("The MCP server is off. It is turned on with FV_MCP_STDIO=true in the instance's own configuration (docs/mcp.md).");
    process.exit(1);
  }
  const handle = await openReadOnly();
  console.error(`finance-view MCP over stdio, reading a ${handle.kind === "postgres" ? "SELECT-only Postgres role" : "read-only copy of the PGlite directory"}`);
  const source = dbSource(handle.db);
  const server = serveStdio(() => createFinanceServer(source, { onError: (e) => console.error(e) }));
  let closing = false;
  const close = async () => {
    if (closing) return;
    closing = true;
    await server.close().catch(() => {});
    await handle.close();
    process.exit(0);
  };
  process.stdin.on("end", close);
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) process.on(signal, close);
}

