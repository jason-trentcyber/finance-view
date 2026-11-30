# ADR-0004: AI-first delivery method

Status: decided 2026-11-30.

## Context

Agents write this codebase. The earlier way of working with them kept a person in the loop for each step: small tasks, manual approval, every change read and hand-merged, and rules written as sentences in an instruction file. Current practice, as set out in the talk cited in `docs/working-method.md`, moves that supervision into the model, the harness and the environment. The product handles financial data, so the parts that cannot be undone need a guarantee and not a sentence.

## Decision

1. **Six guardrails**: context pack, provenance, review agent, eval gate, governance document, ops loop. Defined in `docs/AI-GOVERNANCE.md`.
2. **Where the earlier practice and the talk conflict, the talk wins.**
3. **Auto mode by default**, with larger tasks handed over whole.
4. **Guarantees live in the harness.** Deny rules for secret reads and irreversible actions are committed. Shell commands are sandboxed. Checks that have to run are hooks that block completion.
5. **Coding sessions run on a fresh machine** with no local secrets and no real data.
6. **Done is a check.** Each issue states what done looks like as something a plausible wrong result fails.
7. **One coordinating session** starts, tracks and verifies the coding sessions and writes no code.
8. **Review is by a fresh context**, and a blocking finding is verified by a second pass before it blocks.
9. **Merging is tiered by risk**, decided by the paths touched: documentation on green checks; product changes by the maintainer; auth, real-data handling, ingestion, infrastructure and the guardrails themselves by the maintainer after a second review pass.
10. **The instruction file is short.** It holds what the code cannot show and nothing else.
11. **Decided ADRs are superseded, not edited.**

## Consequences

- The maintainer reviews verification output and risky changes, not every line.
- A rule that matters has to be built as a setting, hook, check or ruleset. `docs/AI-GOVERNANCE.md` tracks which are built and which are still only written down.
- The method depends on features of the coding tool. `docs/working-method.md` records which were verified, and against which version.
- The guardrail files are in separable paths (`.claude/`, `.github/`, `docs/`) so they can be lifted into a template once this project has shown which parts hold up.

## Rejected

- **Manual approval of each command.** People approve dangerous commands more often than the classifier does, and it does not scale past one session.
- **Rules as prose in the instruction file.** Emphasis and long instruction lists make current models worse, and prose is not a guarantee.
- **Every pull request hand-merged.** It spends review on changes a check already covers.
- **A reusable template first.** A template designed before one project has used it is wrong in ways only use shows.
