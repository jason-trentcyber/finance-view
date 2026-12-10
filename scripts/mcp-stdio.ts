/**
 * The private instance's MCP server over stdio (src/mcp/stdio.ts, docs/mcp.md).
 *
 *   FV_MCP_STDIO=true npm run mcp
 */
import { runStdio } from "../src/mcp/stdio";

runStdio().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
