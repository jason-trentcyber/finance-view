# MCP: asking the household's numbers from an assistant

The product offers six read-only tools over the Model Context Protocol (ADR-0008, ADR-0010): `net_worth`, `cashflow`, `recurring_charges`, `search_transactions`, `accounts` and `investments`. Each returns the numbers the dashboard shows for the same inputs, as JSON with amounts in integer cents. Nothing any tool does can change anything. Procedure lives in a skill, not the tools: `skills/monthly-review/` is the example.

## The public demo

The demo serves the tools over HTTP at `/api/mcp`, against the shared synthetic household only. It needs no login, keeps no session, and never sees a visitor's changes. In Claude Code:

```bash
claude mcp add --transport http finance-view-demo https://finance.jtrent.dev/api/mcp
```

Any client that speaks MCP's streamable HTTP transport works the same way. The endpoint is behind the demo's ingress rate limit.

## A private instance

Off by default. Turning it on is the maintainer's decision, recorded in the instance's own configuration outside this repository, because whatever model the client uses receives every tool result: a local model keeps the data on the machine; a hosted one makes its provider a data processor (ADR-0003 clause 8, ADR-0008 clause 8).

It runs over stdio only, started by an MCP client on the same machine as the data. It is never served over the network: `/api/mcp` answers 404 outside the demo.

Add to the instance's settings file (`docs/private-instance.md`):

```bash
export FV_MCP_STDIO=true
```

and point the client at the instance's checkout, with that settings file read. For Claude Code, from the instance's checkout:

```bash
claude mcp add finance-view -- sh -c '. /srv/finance-view/instance.env && cd /srv/finance-view/app && npm run --silent mcp'
```

### How it is read-only

- **PGlite (the default).** The server never opens the household's directory. At start it copies `PGLITE_DIR` into a private temporary directory, sets up a role there with `SELECT` only, and opens the copy as that role with every transaction read-only. An `INSERT`, `UPDATE` or `DELETE` on that connection is refused by the database. The copy is deleted when the client closes the server. The answers are as of the moment it started: restart the client to see a sync.
  Copy while the app is stopped or idle, as with the other commands in `docs/private-instance.md`: a copy taken during a write may fail to open.
- **Postgres.** `DATABASE_URL` is never used. Set `FV_MCP_DATABASE_URL` to a role that can only read, for example:

  ```sql
  create role finance_view_mcp login password '...' nosuperuser nocreatedb nocreaterole noinherit;
  grant connect on database finance_view to finance_view_mcp;
  grant usage on schema public to finance_view_mcp;
  grant select on all tables in schema public to finance_view_mcp;
  ```

  At start the server checks the role is not a superuser, belongs to no other role, and can insert, update, delete or truncate nothing, and refuses to start otherwise. Grant `SELECT` again after a migration adds a table.

## Bounds

A date range is at most 400 days, a search at most 100 characters, a page at most 200 transactions with `next_cursor` for the next. Anything past a bound is refused with a message naming it, never cut down silently.
