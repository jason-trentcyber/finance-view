# ADR-0003: data in and readable transactions

Status: decided 2026-11-30. The aggregator is settled, and the order in clause 1 changed, by ADR-0006. The rejection of natural-language questions is narrowed by ADR-0008. The models are open. The hosted model is chosen by ADR-0013; the local model stays open.

## Context

Bank descriptions are hard to read, and a language model is good at reading them. The same model is a way for financial data to leave the machine and a way for a wrong answer about money to look confident. A forkable project also cannot assume every deployer has an approved application with a bank-data vendor.

## Decision

1. **File import first.** CSV, OFX/QFX and PDF statements go through one ingestion interface, and file import alone is enough to run the product.
2. **An aggregator is an optional adapter** behind the same interface. Choosing one is a maintainer decision because it adds a data processor and may add a cost.
3. **Daily refresh**, plus manual refresh and import. Each account shows its last successful update. Investment values come from imported or synced valuations.
4. **The bank's record is immutable.** Original description, amount, date and balance are stored as received. A readable name and a category are stored alongside them.
5. **Rules first, a model for the remainder.** Established rules apply automatically. Model suggestions that are uncertain wait for review. A correction can become a rule and can be undone.
6. **Uncertain stays uncertain.** The product does not invent a merchant. This is measured by the eval gate.
7. **A provider interface that includes a local model.** A deployer can keep all processing on their own machine.
8. **Hosted processing is opt-in.** On a private instance it is off by default. Turned on, it sends minimal transaction descriptions only. Sending full statements is a separate authorisation.
9. **A model never writes an amount, date or balance.**
10. **Roughly a year of history on first import**, where the source has it. Past balances are not reconstructed from incomplete transactions.

## Open

- Which aggregator, if any. Its coverage of the private instance's institutions, investment providers in particular, is confirmed before it is chosen.
- Which local and hosted models, chosen on measured accuracy once the eval gate exists.

## Consequences

- The product works with no vendor account and no model at all, at lower naming quality.
- The eval gate in `docs/AI-GOVERNANCE.md` applies, because a model is in the product.
- Corrections on a private instance are real data. They do not enter this repository.

## Rejected

- **An aggregator as the default path.** Each deployer would need their own vendor relationship before seeing anything.
- **No model, rules only.** Workable, but it leaves the long tail of descriptions unreadable.
- **Natural-language questions over the data.** The largest surface for wrong answers about money and the hardest to evaluate.
- **Hosted processing on by default.** The default has to be the one that sends nothing.
