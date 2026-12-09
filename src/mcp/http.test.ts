import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { openTestDb, type DbHandle } from "@/db/client";
import { DatabaseSafetyError } from "@/db/safety";
import {
  correctForVisitor,
  decideForVisitor,
  loadBaseSnapshot,
  newVisitorState,
  readSnapshotFile,
  saveConfigForVisitor,
  snapshotFromFile,
  visitorLedger,
  visitorRecurring,
  type BaseSnapshot,
  type SnapshotFile,
} from "@/demo/visitor-state";
import { seedSynthetic } from "@/synthetic/seed";
import { demoMcpEndpoint } from "./http";
import { demoSource } from "./sources";

let h: DbHandle;
let base: BaseSnapshot;
let file: SnapshotFile;
beforeAll(async () => {
  h = await openTestDb();
  await seedSynthetic(h.db);
  file = JSON.parse(JSON.stringify(await readSnapshotFile(h.db))) as SnapshotFile;
  base = await loadBaseSnapshot(h.db);
});
afterAll(async () => h.close());

/** A real MCP client over HTTP to the endpoint, every request carrying `cookie`. */
async function httpClient(endpoint: (r: Request) => Promise<Response>, cookie?: string) {
  const client = new Client({ name: "finance-view-http-test", version: "0" });
  await client.connect(
    new StreamableHTTPClientTransport(new URL("http://demo.invalid/api/mcp"), {
      fetch: (input, init) => {
        const request = new Request(input, init);
        if (cookie) request.headers.set("cookie", cookie);
        return endpoint(request);
      },
    }),
  );
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    expect(r.isError, name).toBeFalsy();
    return JSON.parse((r.content as { text: string }[])[0]!.text) as Record<string, unknown>;
  };
  return { client, call };
}

const QUESTIONS: [string, Record<string, unknown>][] = [
  ["net_worth", {}],
  ["cashflow", {}],
  ["recurring_charges", { status: "all" }],
  ["search_transactions", { query: "cafe", page_size: 200 }],
  ["accounts", {}],
  ["investments", {}],
];

describe("check 9: one visitor's changes are not shown to anyone over MCP", () => {
  it("a correction, a dismissal and a setting in a visitor's session appear in no MCP answer", async () => {
    const endpoint = demoMcpEndpoint(async () => base);
    const before = await httpClient(endpoint);
    const answersBefore = await Promise.all(QUESTIONS.map(([n, a]) => before.call(n, a)));

    const visitor = newVisitorState("visitor-with-changes", Date.now());
    const cafe = base.ledger.transactions.find((t) => t.originalDescription === "CORNER BEAN CAFE")!;
    correctForVisitor(base, visitor, { transactionId: cafe.id, readableName: "A VISITOR'S PRIVATE NAME", categoryId: "travel" });
    const series = visitorRecurring(base, undefined, base.ledger).find((r) => r.status === "active")!;
    decideForVisitor(base, visitor, { seriesKey: series.key, decision: "dismissed" });
    saveConfigForVisitor(visitor, { ...base.config, filter: { ...base.config.filter, notInNetWorth: ["checking"] } });
    // The visitor's own view changed.
    expect(visitorLedger(base, visitor).transactions.find((t) => t.id === cafe.id)!.readableName).toBe("A VISITOR'S PRIVATE NAME");

    // Asked again, even by a client presenting that visitor's cookie, every answer is the shared household's.
    const after = await httpClient(endpoint, `fv_visitor=${visitor.id}`);
    const answersAfter = await Promise.all(QUESTIONS.map(([n, a]) => after.call(n, a)));
    expect(answersAfter).toEqual(answersBefore);
    expect(JSON.stringify(answersAfter)).not.toContain("A VISITOR'S PRIVATE NAME");
    expect((await after.call("search_transactions", { query: "PRIVATE NAME" })).total_matches).toBe(0);
    expect((await after.call("net_worth")).left_out_of_net_worth).toEqual([]);
    await before.client.close();
    await after.client.close();
  });
});

describe("check 10: the demo's endpoint refuses data without the synthetic marker", () => {
  it("serves the synthetic snapshot", async () => {
    const c = await httpClient(demoMcpEndpoint(async () => snapshotFromFile(file)));
    expect(((await c.call("accounts")).accounts as unknown[]).length).toBe(base.ledger.accounts.length);
    await c.client.close();
  });

  it("refuses to start on a snapshot not marked synthetic, and answers nothing from it", async () => {
    expect(() => snapshotFromFile({ ...file, dataset: "household" as "synthetic" })).toThrow(DatabaseSafetyError);
    const unmarked = { ...base, dataset: undefined } as unknown as BaseSnapshot;
    expect(() => demoSource(unmarked)).toThrow(/only the synthetic household/);

    const errors: unknown[] = [];
    const endpoint = demoMcpEndpoint(async () => unmarked, (e) => errors.push(e));
    const response = await endpoint(
      new Request("http://demo.invalid/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "accounts", arguments: {} } }),
      }),
    );
    expect(response.status).toBe(503);
    const body = await response.text();
    expect(body).not.toContain(base.ledger.accounts[0]!.name);
    expect(errors[0]).toBeInstanceOf(DatabaseSafetyError);
  });
});
