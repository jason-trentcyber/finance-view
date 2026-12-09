import { createMcpHandler, type McpHttpHandler } from "@modelcontextprotocol/server";
import type { BaseSnapshot } from "@/demo/visitor-state";
import { createFinanceServer } from "./server";
import { demoSource } from "./sources";

/*
 * The demo's MCP endpoint over HTTP (ADR-0008 clause 7, ADR-0009): stateless,
 * one server instance per request, inside the existing Next.js process. It
 * reads the shared synthetic snapshot and never a visitor's cookie or state.
 */

/** Small, because nothing here ever changes: there is nothing to stream or to subscribe to. */
export const MCP_HTTP_LIMITS = { maxRequestBodySize: 16 * 1024, maxSubscriptions: 8 } as const;

const unavailable = () => Response.json({ error: "The MCP endpoint is not available." }, { status: 503, headers: { "cache-control": "no-store" } });

/**
 * The endpoint's request handler. The snapshot is loaded and checked for the
 * synthetic marker before anything is served; a snapshot without it is
 * refused on every request, and nothing is answered from it.
 */
export function demoMcpEndpoint(loadBase: () => Promise<BaseSnapshot>, onError: (error: unknown) => void = console.error) {
  let handler: Promise<McpHttpHandler> | undefined;
  return async (request: Request): Promise<Response> => {
    handler ??= loadBase().then((base) => {
      const source = demoSource(base);
      return createMcpHandler(() => createFinanceServer(source, { onError }), {
        responseMode: "json",
        maxRequestBodySize: MCP_HTTP_LIMITS.maxRequestBodySize,
        maxSubscriptions: MCP_HTTP_LIMITS.maxSubscriptions,
        onerror: onError,
      });
    });
    let h: McpHttpHandler;
    try {
      h = await handler;
    } catch (error) {
      handler = undefined;
      onError(error);
      return unavailable();
    }
    return h.fetch(request);
  };
}
