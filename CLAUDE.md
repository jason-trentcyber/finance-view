# Finance View

A single-household finance dashboard, built in public with AI coding agents. This file holds only what the code cannot tell you.

## Boundaries that are decisions, not accidents

- The product is read-only. Nothing in it initiates a payment, transfer or trade, and no dependency that can do so is added (ADR-0001).
- This repository is public and contains synthetic data only. Real household data and the private instance's configuration live outside the repository tree. If a task seems to need real data, stop and say so.
- A bank's original transaction text, amount, date and balance are never altered. Readable names and categories are stored alongside them (ADR-0003).
- Portfolio value change is not investment return. A deposit is not a gain, and a transfer between the household's own accounts is neither income nor spending.
- Decided ADRs are not edited. A change is a new ADR plus a status pointer on the old one (`docs/adr/README.md`).

## Things worth knowing before you start

- The environment example file is `env.example`, not `.env.example`, because every `.env*` path is denied to agents in `.claude/settings.json`.
- Adding a data source, a hosted service, or anything with a recurring cost is a human decision. Open an issue instead of adding it.
- A pull request needs one linked issue, exactly one `agent:*` label and a `Model:` line. The rules and the reasons are in `docs/AI-GOVERNANCE.md`.
- When you report work as done, include the actual output of the checks you ran.
