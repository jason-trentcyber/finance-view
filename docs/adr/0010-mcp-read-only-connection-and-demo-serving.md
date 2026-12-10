# ADR-0010: how the MCP server's connection is read-only, and how the demo serves it

Status: proposed 2026-12-09, in the pull request for issue #80. Decided when the maintainer merges it. Settles the three items ADR-0008 left open; the rest of ADR-0008 stands.

## Context

ADR-0008 decided that the MCP server cannot change anything, enforced by what its connection can reach, and left open how that connection is made read-only, how the demo serves HTTP, and which SDK. Each was tried in a throwaway spike before this was written. The spike ran PGlite 0.6 as the app does and a real Postgres 16 server.

**Postgres.** A login role created `nosuperuser nocreatedb nocreaterole noinherit` and granted `SELECT` only: `INSERT`, `UPDATE` and `DELETE` were each refused with "permission denied". So were `SET ROLE postgres`, `SET SESSION AUTHORIZATION postgres`, `ALTER ROLE ... SUPERUSER` and `CREATE TABLE`; `GRANT INSERT` to itself granted nothing. A read-only transaction alone (`default_transaction_read_only`) refused the writes, but the same session turned it off with one `SET` and then wrote.

**PGlite.** PGlite has no separate login: its session user is always the superuser `postgres`, whatever `username` it is opened with. Opened as a `SELECT`-only role, the writes were refused; after `SET ROLE postgres` on the same connection, they succeeded. `default_transaction_read_only` was likewise lifted with one `SET`. A data directory with `standby.signal`, which would make Postgres itself refuse every write, failed to start. PGlite also allows one process at a time to open a directory (`docs/private-instance.md`), so an MCP server could not open the household's directory while the app runs anyway.

**The demo.** `createMcpHandler` from the SDK takes a web `Request` and returns a `Response`, so it fits a Next.js route in the existing process. With one stateless server instance per request it keeps nothing between requests. Under the existing 500-visitor load test, with each visitor also asking three MCP questions, the built image under a 512 MiB limit measured on 2026-12-09, on the same machine and run for `main`'s image beside it:

| | `main` | with MCP |
|---|---|---|
| Server RSS, idle (healthy after start) | 96 MiB | 100 MiB |
| Server RSS, peak, 500 visitors | 165 MiB | 179 MiB |
| MCP tool calls answered | none | 1,500, none failed |

**The SDK.** The official TypeScript SDK's current line is v2, published as `@modelcontextprotocol/server` (runtime dependencies: `@modelcontextprotocol/core`, `zod`, `@opentelemetry/api`) and `@modelcontextprotocol/client`. v1's single `@modelcontextprotocol/sdk` brings Express, Hono, a JWT library and about fifteen more packages into the image.

## Decision

1. **Postgres: a role with `SELECT` only, checked before anything is served.** The MCP server connects with its own URL, `FV_MCP_DATABASE_URL`, never `DATABASE_URL`. On opening, the connection checks that its role is not a superuser and cannot create roles or databases or bypass row security, is a member of no role it could switch to, can insert, update, delete or truncate no table, insert or update no column, and advance no sequence, and can create nothing in any schema. Any one of these refuses the start. Transactions are also read-only by default, as a second layer, not as the guarantee. The maintainer creates the role (`docs/mcp.md`).
2. **PGlite: a copy, opened as a `SELECT`-only role.** The household's directory is never opened. The server copies it into a private temporary directory, sets up a role there with `SELECT` only, and opens the copy as that role with every transaction read-only, then runs the same check as clause 1. The database refuses an `INSERT`, `UPDATE` or `DELETE` on that connection. Because PGlite's session can lift the role, the guarantee that the household's data is not changed is the copy: whatever happens on the connection happens to a directory that is deleted when the server stops. The answers are as of the start.
3. **The demo serves MCP from a route in the existing Next.js process**, `/api/mcp`, stateless, one server instance per request, JSON responses, a 16 KiB body limit. It reads only the shared snapshot, checks the snapshot's synthetic marker before serving, and answers 503 otherwise. Outside the demo the route answers 404. No manifest changes: the same pod, port, ingress rate limit and NetworkPolicy.
4. **The SDK is `@modelcontextprotocol/server` 2.x**, with `@modelcontextprotocol/client` 2.x as a development dependency for tests and the load test. It serves both the 2026-07-28 protocol and 2025-era clients.

## Consequences

- On a private instance with PGlite, an MCP answer can be older than the app's. Restarting the client takes a fresh copy.
- The copy holds real data in a temporary directory while the server runs. It is created readable by its owner only and removed on close; a server killed without closing leaves it behind in the system's temporary directory.
- A Postgres role must be granted `SELECT` again after a migration adds a table, or the new table's tool fails. It fails closed: the role still cannot write.
- The demo's idle memory rises by about 4 MiB and its peak under load by about 14 MiB, well inside the budget in ADR-0005.

## Rejected

- **A read-only transaction alone,** on either database: the same connection lifts it with one statement.
- **A `SELECT`-only role on the household's PGlite directory,** without a copy: PGlite's session lifts the role, and the directory cannot be opened while the app runs.
- **A standby (recovery-mode) PGlite:** it does not start.
- **A second process for the demo's MCP endpoint:** a second image or pod for an endpoint that measured 14 MiB at peak.
- **The v1 SDK package:** about seventeen more runtime packages in the image for the same protocol.
