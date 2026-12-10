import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import type { DashboardConfig } from "@/config/dashboard";
import type { Ledger } from "@/server/ledger";
import { withDecisions } from "@/server/recurring";
import { DEFAULT_CONFIG } from "@/config/dashboard";
import { createFinanceServer } from "./server";
import type { McpSource } from "./tools";

/** Test helpers: a real MCP client connected in memory to a server over a source. */
export interface Connected {
  client: Client;
  /** Calls a tool; returns the parsed answer, or throws with the refusal's text. */
  call: (name: string, args?: Record<string, unknown>) => Promise<Record<string, unknown>>;
  /** Calls a tool expecting a refusal; returns its text. */
  refusal: (name: string, args?: Record<string, unknown>) => Promise<string>;
  /** Every text the server sent, successful or not, in order. */
  texts: string[];
  close: () => Promise<void>;
}

export async function connect(source: McpSource): Promise<Connected> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const server = createFinanceServer(source);
  await server.connect(serverSide);
  const client = new Client({ name: "finance-view-test", version: "0" });
  await client.connect(clientSide);
  const texts: string[] = [];
  const raw = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args });
    const text = (r.content as { type: string; text: string }[]).map((c) => c.text).join("\n");
    texts.push(text);
    return { isError: Boolean(r.isError), text };
  };
  return {
    client,
    texts,
    call: async (name, args) => {
      const r = await raw(name, args);
      if (r.isError) throw new Error(`${name} refused: ${r.text}`);
      return JSON.parse(r.text) as Record<string, unknown>;
    },
    refusal: async (name, args) => {
      const r = await raw(name, args);
      if (!r.isError) throw new Error(`${name} answered instead of refusing`);
      return r.text;
    },
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

/** A source over a hand-built ledger. */
export function ledgerSource(ledger: Ledger, config: DashboardConfig = DEFAULT_CONFIG): McpSource {
  return { ledger: async () => ledger, config: async () => config, recurring: async (l) => withDecisions(l, new Map()) };
}
