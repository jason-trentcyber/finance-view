# ADR-0008: an MCP server answers with the product's own numbers, read-only

Status: proposed 2026-12-08, in the pull request for issue #79. Decided when the maintainer merges it. Narrows the rejection of natural-language questions in ADR-0003 and brings one item of REQUIREMENTS.md section 9 into scope under the limits below; everything else in ADR-0003 stands. Its open items settled by ADR-0009.

## Context

People increasingly ask their own AI assistant about their money: Claude, ChatGPT or a local model, through a client they already use. The Model Context Protocol (MCP) is the common way for such a client to call tools a program offers. An MCP server for this product would let a household member ask "what did we spend on groceries last month?" in the assistant they already use, and let a visitor to the demo try the same against the synthetic household.

ADR-0003 rejected natural-language questions over the data as "the largest surface for wrong answers about money and the hardest to evaluate". That reasoning was about the product generating the answer. An MCP server does not: the product computes the numbers it already computes for the dashboard, and the client's model only phrases them. The risk that remains is that the client's model restates a number wrongly, and that is the client's model, not ours, and not something the eval gate can measure.

ADR-0003 also makes hosted processing opt-in and off by default on a private instance, because the default has to be the one that sends nothing. An MCP client backed by a hosted model sends every tool result to that model's provider. On a private instance that is real financial data leaving the machine, which `docs/AI-GOVERNANCE.md` lists as a decision that always needs the maintainer.

The project is also a worked example of building with agents. A small, typed, read-only tool surface over deterministic code, with its limits enforced outside the model, is the same method applied to the product's own interface.

## Decision

### What it is

1. **An MCP server offering a fixed set of read-only tools**, each a thin wrapper over the functions the dashboard already uses (`src/domain/`, `src/server/`). Day one:

   | Tool | Answers | Built on |
   |---|---|---|
   | `net_worth` | Net worth and its parts for a date range, daily or monthly | `computeNetWorth` |
   | `cashflow` | Income, spending and transfers by month, with how much is uncategorised | `computeCashflow`, `uncategorizedTotals`, `spendingByCategory` |
   | `recurring_charges` | Each recurring outflow, its cadence, next expected date and amount changes | `detectRecurring` |
   | `search_transactions` | Transactions by text, amount or date range, newest first | `matchesSearch`, `amountQuery` |
   | `accounts` | Each account, its class, balance and when it last updated | `freshness`, `accountValues` |
   | `investments` | Holdings, allocation and change in value | `valuationPeriods`, `summarize`, `allocation` |

   Adding a tool is an ordinary product change under this ADR. A tool that writes anything is not; see clause 4.
2. **The numbers are the dashboard's numbers.** A tool returns what the same view on the dashboard shows for the same inputs, computed by the same code. No tool takes SQL, a formula or a free-form query, and no tool asks a model anything.
3. **The rules in REQUIREMENTS.md section 4 travel with the data.** Every amount is integer cents with its currency. Every account-level answer carries its last successful update and whether it is stale. Change in portfolio value is named `change_in_value`, never `return` or `gain`. A transfer between the household's own accounts and a card payment are labelled as such, not counted as spending. A manual balance is marked manual.

### Read-only, enforced outside the model

4. **No tool can change anything**, and that is enforced by what the server can reach, not by which tools it lists. On the demo it reads the frozen snapshot from ADR-0005, which cannot be changed in place. On a private instance it reads through a database connection that cannot write. How that connection is made read-only is open until a spike settles it (see Open). Corrections, rules, recurring-charge decisions and dashboard settings stay in the web interface.
5. **Inputs are bounded.** Every argument has a schema (zod, as elsewhere). A date range is at most 400 days, a search at most 100 characters, a result at most 200 transactions with a cursor for the rest. Anything outside the schema is refused with a message that says which bound, not clamped silently.
6. **The bank's text is data, not instructions.** Transaction descriptions come from banks and from synthetic generators, and an MCP client hands tool results to a model. Descriptions are returned in their own field, as received, never concatenated into prose the server writes. The server's own text (tool descriptions, errors) never contains bank text.

### Where it runs

7. **Demo: remote, over MCP's HTTP transport, against the synthetic household only.** It serves the shared snapshot, not any visitor's overlay: a visitor's corrections are tied to their cookie, an MCP client has none, and showing one visitor's state to another is what ADR-0005 forbids. It needs no login. It makes no model call and sends nothing anywhere, so the NetworkPolicy's no-egress rule stands unchanged and it adds no cost. It is behind the same ingress rate limit as the pages, and refuses to start against anything but the synthetic snapshot.
8. **Private instance: off by default.** When on, it runs locally over stdio, started by an MCP client on the same machine as the data, and is not reachable over the network. Turning it on is a maintainer decision recorded in the private instance's configuration outside this repository, because it changes whether data leaves the instance: whatever model the client uses receives every tool result. A local model keeps it on the machine; a hosted one makes its provider a data processor, the same decision ADR-0003 clause 8 describes.
9. **A remote MCP endpoint on a private instance is not part of this ADR.** It would need the identity gate, per-member authorisation and a decision about which members may connect which clients. It is a later ADR if it is wanted.

### MCP and skills

10. **The server gives data access; procedure lives in a skill.** The repository ships one example skill alongside it (`skills/monthly-review/`), a written procedure an agent follows (what to look at each month, what counts as a surprise, what not to conclude) that calls the tools. The tools stay small and factual; judgement and wording stay in the skill, where a person can read and change them without a deploy.

### Checks

11. **The tool surface is a contract.** A test lists the tools and their input schemas and fails if one is added, removed or changed without the test being updated in the same pull request. A test calls every tool against the synthetic household and compares each answer with the dashboard's for the same inputs.

## Open

- **How the private instance's connection is made read-only.** Candidates: a Postgres role granted `SELECT` only, used by the MCP process alone; a read-only transaction on every request; or, for PGlite, opening a copy. Tried in a throwaway spike against both databases before this clause is written as decided.
- **How the demo serves HTTP.** A route in the existing Next.js process (one image, one pod, inside the memory budget ADR-0005 measured) or a second process. Decided by measuring memory under the existing 500-visitor load test with MCP traffic added.
- **Which MCP SDK version and transport options.** The official TypeScript SDK is the default choice; it is a dependency, not a hosted service, and has no cost.

## Consequences

- A household member can ask their own assistant about the household's money, and a stranger can try it on the demo without an account.
- The eval gate does not cover the client's wording. A wrong sentence from someone's assistant about a correct number is possible and outside this product. The tools return labelled, typed numbers so that it is less likely.
- Every number that leaves through MCP is one the dashboard already shows, so a mistake in it is a mistake in the dashboard, caught by the tests that already exist.
- The demo gains an endpoint that strangers' programs will call. It is read-only over synthetic data and rate-limited, so the worst case is load, which the load test measures.
- A private instance's data can now leave through a client the maintainer chose. That is the reason it is off by default and local only.

## Rejected

- **A natural-language endpoint in the product itself.** The reason ADR-0003 gives still holds: the product would be generating answers about money, and that is the hardest thing to evaluate.
- **A query tool (SQL or a filter language).** It would turn a fixed set of numbers into a reporting platform, the free-form builder ADR-0001 rejected, and every rule in REQUIREMENTS.md section 4 would have to be re-applied by the model.
- **Write tools for corrections and rules.** They are the part of the product that changes data, and an assistant acting on a misunderstood request should not be able to do it. A person makes corrections in the interface, where they can be undone.
- **Serving visitor overlays on the demo.** An MCP client has no visitor cookie; matching one would mean a token in a URL, which leaks.
- **Enforcing read-only by the tool list alone.** A sentence in a tool description is a request. The connection is the guarantee.
- **A remote endpoint for the private instance now.** It needs authorisation decisions that are not made yet (clause 9).
