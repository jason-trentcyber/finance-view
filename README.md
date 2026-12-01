# Finance View

A dashboard that shows one household all of its finances and investments in one place: net worth over time, monthly cashflow and recurring charges, with bank transactions translated into something readable. It is read-only. It never moves money.

Status: milestone 2, a public demo of the synthetic household at https://finance.jtrent.dev, once the maintainer has run its first deploy.

## Running it

Node 22 or later. No database server is needed: without `DATABASE_URL` the app uses PGlite, which is Postgres compiled to WASM, and fills it with the synthetic household on first start. Optional settings are in `env.example`.

| Command | What it does |
|---|---|
| `npm run dev` | Run locally at http://localhost:3000 |
| `npm run lint` | ESLint and the TypeScript compiler |
| `npm test` | Unit and database tests (Vitest, in-memory Postgres) |
| `npm run build` | Production build |
| `npm run test:e2e` | Browser tests against the production build: the 390 px phone layout, the dashboard fitting one screen at 1440 x 900 and 1920 x 1080, and both colour themes with an axe contrast check (run `npm run build` first) |
| `npm run db:reset` | Start again from a freshly generated synthetic household |
| `E2E_DEMO=true npm run test:e2e` | The browser tests in demo mode, where every visitor's changes are their own (run `npm run build` first) |

Against a Postgres server (`DATABASE_URL`), nothing is seeded unless `FV_SEED_SYNTHETIC=true`, and `npm run db:reset` refuses any database that is not marked as the synthetic household. The tests for that need a throwaway server in `TEST_DATABASE_URL`; CI provides one.

CI runs lint, test, build and the browser tests on every pull request (`.github/workflows/ci.yml`). It also builds the container image, runs the browser tests and a 500-visitor load test against the running container, and validates the Kubernetes manifests.

## The public demo

With `FV_DEMO=true` the app serves the synthetic household to the public: each visitor's corrections, rules, dashboard layout and recurring-charge decisions are their own, kept in memory, deleted after 24 hours idle or at "Start over", and never written to the database. The container image (`Dockerfile`) runs in demo mode. How it is hosted and why is in [ADR-0005](docs/adr/0005-demo-hosting-and-visitor-isolation.md); how it is deployed, and the maintainer's one-time steps, are in [docs/deploy.md](docs/deploy.md).

## How it is built

AI coding agents write this codebase under guardrails that are enforced by settings, hooks and checks instead of by instructions. How that works, and what is and is not built yet, is written down here:

| Document | What it covers |
|---|---|
| [REQUIREMENTS.md](REQUIREMENTS.md) | What is being built, what is not, and the open items |
| [docs/working-method.md](docs/working-method.md) | How sessions run: auto mode, deny rules, sandboxing, verification points, hooks, review by risk, one coordinating session |
| [docs/AI-GOVERNANCE.md](docs/AI-GOVERNANCE.md) | Who may do what, provenance, merge tiers, the review agent, the eval gate, the ops loop, and the state of each enforcement mechanism |
| [docs/adr/](docs/adr/README.md) | Architecture decisions |
| [CLAUDE.md](CLAUDE.md) | The context pack: only what an agent cannot learn from the code |
| [.claude/settings.json](.claude/settings.json) | The committed deny rules and sandbox configuration |

## Data

This repository contains synthetic data only. Real household data and private-instance configuration never live here.

## Licence

Apache-2.0.
