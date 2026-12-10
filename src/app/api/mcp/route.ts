import { demoMcpEndpoint } from "@/mcp/http";
import { demoBase, isDemo } from "@/server/demo";

/**
 * The public demo's MCP endpoint (ADR-0008 clause 7): read-only tools over the
 * shared synthetic household. Not served anywhere but the demo: a private
 * instance's MCP server runs over stdio only (scripts/mcp-stdio.ts).
 */
export const dynamic = "force-dynamic";

const endpoint = demoMcpEndpoint(demoBase);

async function handle(request: Request): Promise<Response> {
  if (!isDemo()) return new Response("Not found", { status: 404 });
  return endpoint(request);
}

export { handle as DELETE, handle as GET, handle as POST };
