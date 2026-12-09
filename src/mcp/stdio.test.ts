import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { openDb } from "@/db/client";
import { ensureSynthetic } from "@/db/safety";
import { seedSynthetic } from "@/synthetic/seed";
import { mcpStdioEnabled } from "./stdio";

/** The private instance's server as an MCP client starts it: a child process over stdio. */
describe("the private instance's MCP server over stdio", () => {
  let dir: string;
  beforeAll(async () => {
    dir = mkdtempSync(path.join(tmpdir(), "fv-household-"));
    const h = await openDb({ url: "", dir });
    await ensureSynthetic(h.db, "pglite", seedSynthetic, {});
    await h.close();
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const env = (extra: Record<string, string>): NodeJS.ProcessEnv => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== "DATABASE_URL" && k !== "FV_MCP_DATABASE_URL") out[k] = v;
    return { ...out, PGLITE_DIR: dir, ...extra } as unknown as NodeJS.ProcessEnv;
  };

  it("is off unless configured", () => {
    expect(mcpStdioEnabled({})).toBe(false);
    expect(mcpStdioEnabled({ FV_MCP_STDIO: "true" })).toBe(true);
    expect(() => mcpStdioEnabled({ FV_MCP_STDIO: "maybe" })).toThrow();
    const r = spawnSync("npx", ["tsx", "scripts/mcp-stdio.ts"], { encoding: "utf8", env: env({ FV_MCP_STDIO: "" }), input: "" });
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/The MCP server is off/);
  });

  it("answers a real client started the way an MCP client starts it", async () => {
    const client = new Client({ name: "finance-view-stdio-test", version: "0" });
    await client.connect(new StdioClientTransport({ command: "npx", args: ["tsx", "scripts/mcp-stdio.ts"], env: env({ FV_MCP_STDIO: "true" }) as Record<string, string>, stderr: "pipe" }));
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["accounts", "cashflow", "investments", "net_worth", "recurring_charges", "search_transactions"]);
    const r = await client.callTool({ name: "accounts", arguments: {} });
    expect(r.isError).toBeFalsy();
    expect(JSON.parse((r.content as { text: string }[])[0]!.text).accounts.length).toBeGreaterThan(5);
    await client.close();
  });
});
