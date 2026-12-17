# ADR-0001: product boundaries

Status: decided 2026-11-30. Category budgets added to the scope in clause 5 by ADR-0011.

## Context

A finance dashboard built by AI agents has two ways to do real harm: moving money, and exposing a household's financial data. Both are cheaper to rule out at the start than to guard later. The project is also meant to be read and forked, which pulls toward a public repository and a public demo.

## Decision

1. **Read-only.** The product never initiates a payment, transfer, trade or bill payment, and takes no dependency or credential scope that could. This is a boundary, not a feature flag.
2. **One household per instance.** There is no multi-tenancy. A private instance has a small number of household members with separate logins and shared data. Other people run their own instance from a fork.
3. **Two instances, separated.** A public demo on a synthetic household, and a private instance on real data. They have separate databases and credentials and do not share a host.
4. **Public repository, synthetic data only.** The repository is public from the first commit. Real data, the household's institution list and private-instance configuration live outside the repository tree.
5. **Day-one scope.** Net worth over time, monthly cashflow and recurring charges, with investments shown as balances, holdings, allocation and change in value. Configuration is limited to showing, hiding and reordering predefined widgets and saving filters.
6. **The demo is interactive but closed.** Visitors can explore, reconfigure and correct transactions against synthetic data in isolated, resettable state. No real connections, no personal uploads, no unrestricted paid model calls.

## Consequences

- An agent's mistake costs a wrong number, not moved money.
- Agents never need real data to do their work, so coding sessions can run where none is present.
- Access control is a household login, not tenant isolation, which removes a class of bugs and a class of review.
- Everything in `REQUIREMENTS.md` section 9 is out until a later ADR brings it in.

## Rejected

- **Hosting other households.** Holding strangers' financial data is a liability with no benefit to the project's purpose.
- **A read-only demo.** It would not show the correction loop, which is the part of the product that differs from a chart.
- **A private repository until launch.** The separation of public code from private data is easiest to keep when it is true from the first commit.
- **A free-form dashboard builder.** It turns a dashboard into a reporting platform.
