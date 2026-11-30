# Finance View

A dashboard that shows one household all of its finances and investments in one place: net worth over time, monthly cashflow and recurring charges, with bank transactions translated into something readable. It is read-only. It never moves money.

Status: scope and method are settled. No application code yet.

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
