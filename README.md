# Finance View

A dashboard that shows one household all of its finances and investments in one place: net worth over time, monthly cashflow and recurring charges, with bank transactions translated into something readable. It is read-only. It never moves money.

Status: a public demo on a synthetic household is live at https://finance.jtrent.dev. Importing real statements and the private instance are next.

## How this is built

AI coding agents write this codebase. A person decides what gets built, reviews the evidence and merges. The interesting part is what sits between those two.

### The loop

1. Scope is settled by structured questioning before any code exists, and each decision is written down as an [architecture decision record](docs/adr/README.md).
2. Work is handed over as an issue that says what done looks like, as checks named for the wrong result they catch. "Card payments counted twice" is a check; "implement cashflow" is not.
3. An agent takes a whole milestone in one session, on a fresh machine that holds no secrets and no real data. It splits the work, writes the tests and opens a pull request with the actual output of every check.
4. CI repeats the checks on GitHub: lint, unit tests, browser tests, the container image under a 500-visitor load test, and the Kubernetes manifests.
5. A second review happens in a fresh context that did not write the change. The maintainer reads the evidence, not every line, and merges. Changes to auth, real data, infrastructure or the guardrails themselves get a second review pass first.
6. A merge to `main` that passes CI deploys itself to the demo.

### Guarantees live outside the model

An instruction in a prompt is a request. Anything that cannot be taken back is blocked by the tooling instead.

| Rule | How it is enforced | State |
|---|---|---|
| Agents cannot read secrets or credentials | Committed deny rules | Working, tested |
| A test run cannot read them either, or reach the network | Sandbox on shell commands | Working on the development machine |
| No change reaches `main` without a pull request and four green checks | Branch ruleset, no bypass | Working |
| The deploy can change one Deployment in one namespace and nothing else | Namespace-limited identity | Working |
| Every change names the model that wrote it | Pull request template | By convention; the blocking check is not built |
| Lint and tests run before a task counts as done | Hooks | Not built |
| Review by a separate agent on every pull request | CI check | Not built; done by hand today |
| Model-dependent behaviour cannot regress unnoticed | Eval gate: a required CI check that replays recorded completions and spends nothing | Built; the maintainer recorded the first completions and committed the first baseline on 2027-01-02 (#94) |

### When something goes wrong

The fix is a check, not a sentence. Two pull requests each passed alone and broke `main` together, because one check was not yet required to merge. The repair was a layout fix plus making all four checks required.

### Where it is written down

| Document | What it covers |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | What is being built, what is not, and the open items |
| [docs/working-method.md](docs/working-method.md) | How sessions run: auto mode, deny rules, sandboxing, verification points, hooks, review by risk, one coordinating session |
| [docs/AI-GOVERNANCE.md](docs/AI-GOVERNANCE.md) | Who may do what, provenance, merge tiers, the review agent, the eval gate, the ops loop, and the state of each enforcement mechanism |
| [docs/adr/](docs/adr/README.md) | Architecture decisions |
| [docs/private-instance.md](docs/private-instance.md) | Setting up and looking after a private instance: where things live, first connection, syncing, updating, rebuilding history from statement files, backups |
| [CLAUDE.md](CLAUDE.md) | The context pack: only what an agent cannot learn from the code |
| [.claude/settings.json](.claude/settings.json) | The committed deny rules and sandbox configuration |


## Running it

Node 22 or later. No database server is needed: without `DATABASE_URL` the app uses PGlite, which is Postgres compiled to WASM, and fills it with the synthetic household on first start. Optional settings are in `env.example`.

| Command | What it does |
|---|---|
| `npm run dev` | Run locally at http://localhost:3000 |
| `npm run lint` | ESLint and the TypeScript compiler |
| `npm test` | Unit and database tests (Vitest, in-memory Postgres) |
| `npm run build` | Production build |
| `npm run eval` | The eval gate for transaction naming: replays recorded model completions over a synthetic golden set and holds three metrics to the committed baseline. Calls no model and needs no key ([evals/README.md](evals/README.md)) |
| `npm run test:e2e` | Browser tests against the production build: the 390 px phone layout, the dashboard fitting one screen at 1440 x 900 and 1920 x 1080, and both colour themes with an axe contrast check (run `npm run build` first) |
| `npm run db:reset` | Start again from a freshly generated synthetic household |
| `E2E_DEMO=true npm run test:e2e` | The browser tests in demo mode, where every visitor's changes are their own (run `npm run build` first) |

Against a Postgres server (`DATABASE_URL`), nothing is seeded unless `FV_SEED_SYNTHETIC=true`, and `npm run db:reset` refuses any database that is not marked as the synthetic household. The tests for that need a throwaway server in `TEST_DATABASE_URL`; CI provides one.

CI runs lint, test, build, the eval gate and the browser tests on every pull request (`.github/workflows/ci.yml`). It also builds the container image, runs the browser tests and a 500-visitor load test against the running container, and validates the Kubernetes manifests.

## The public demo

With `FV_DEMO=true` the app serves the synthetic household to the public: each visitor's corrections, rules, dashboard layout and recurring-charge decisions are their own, kept in memory, deleted after 24 hours idle or at "Start over", and never written to the database. The container image (`Dockerfile`) runs in demo mode. How it is hosted and why is in [ADR-0005](docs/adr/0005-demo-hosting-and-visitor-isolation.md); how it is deployed, and the maintainer's one-time steps, are in [docs/deploy.md](docs/deploy.md).

## Data

This repository contains synthetic data only. Real household data and private-instance configuration never live here.

How a private instance is set up, synced, rebuilt and backed up, with its data kept outside any checkout, is in [docs/private-instance.md](docs/private-instance.md).

## Licence

Apache-2.0.
