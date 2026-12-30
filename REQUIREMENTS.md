# Requirements

Status: scope settled 2026-11-30. Milestone 1 is merged; its eval gate (#3) is built, and holds the model to the recordings and baseline the maintainer commits. Milestone 2, the public demo, is live at <https://finance.jtrent.dev>. Milestone 3 has started with the bank aggregator adapter (#33, ADR-0006); nothing has run against real accounts yet.

## 1. What this is

A dashboard that shows one household all of its finances and investments in one place, and makes bank transactions readable. It is also a worked example of building software with AI coding agents under enforced guardrails; that method is described in `docs/working-method.md` and `docs/AI-GOVERNANCE.md`.

## 2. Who uses it

- One deployment serves one household. There is no multi-tenancy. Anyone who wants their own forks the repository and runs their own instance.
- The private instance has two household members with separate logins and shared data. It has to work well on a phone.
- A public demo instance runs on a synthetic household. Visitors can explore the dashboard, change its configuration and try transaction corrections. Visitor state is isolated and resettable. The demo accepts no real bank connections and no uploads of personal files, and makes no unrestricted paid model calls.

## 3. Day-one questions it answers

1. **Net worth over time.** Connected accounts plus manually maintained assets and debts such as a home, vehicles, a mortgage and loans. A manual balance carries an "as of" date and is shown as manual, not synced.
2. **Monthly cashflow.** Income against spending, trends and category breakdowns.
3. **Recurring charges.** Every recurring outflow: subscriptions, utilities, insurance, mortgage and loan payments. Each shows its cadence, next expected charge and amount changes, and can be confirmed or dismissed.
4. **What is left this month.** A monthly amount can be set for a spending category. The current month shows what is spent against it and what is left, and says when it is over. Spending with no category is shown beside the budgets, in none of them. Added 2026-12-16 under the limits in ADR-0011 (#87); it was out of scope before.

Investments show balances and history, holdings, allocation and change in portfolio value.

## 4. Rules the numbers follow

- A transfer between the household's own accounts is not income or spending. A credit-card payment does not count the spending twice. Refunds are handled explicitly.
- Change in portfolio value is not labelled as return. A deposit is not a gain.
- A recurring payment can appear under recurring charges without counting as spending in cashflow.
- Historical balances are not invented from incomplete transaction history.
- Every account shows when it last updated successfully. Stale data does not look current.

## 5. Dashboard configuration

Show, hide and reorder predefined widgets. Save account filters and date ranges. There is no custom chart, formula or layout builder.

## 6. Getting data in

- File import (CSV, OFX/QFX, PDF statements) is the path that needs no vendor. It is not built yet.
- A bank aggregator is an optional adapter behind the same ingestion interface. SimpleFIN Bridge was chosen on 2026-12-03 and is built first (ADR-0006).
- Data refreshes daily, with manual refresh and import on demand. Investment values come from imported or synced valuations, not a live market-price service.
- The first import brings in roughly a year of history where the source has it.

## 7. Readable transactions

- The product suggests a readable name and category for each transaction. Established rules apply automatically; uncertain suggestions wait for review. A correction can become a reusable rule and can be undone.
- An uncertain match stays uncertain. The product does not invent a merchant.
- Rules run first. A language model handles what the rules cannot, behind a provider interface that includes a local model.
- On a private instance, hosted model processing is off by default. Turning it on is explicit and sends only minimal transaction descriptions. Full statements stay local unless separately authorised.
- A model never changes an amount, date or balance.

## 8. Real data boundary

- This repository is public from the first commit and holds synthetic data only.
- Real data, the list of the household's institutions, credentials and private-instance configuration live outside the repository tree.
- The private and demo instances have separate databases and separate credentials. They do not share a host: the demo runs on the existing cluster, the private instance on a separate machine.
- The private instance is reached at a public URL behind an identity gate, plus the application's own login.
- Corrections made on a private instance do not flow into this repository. Eval examples are synthetic or hand-curated.

## 9. Not in scope

- Any money movement: payments, transfers, trades, bill pay.
- Multi-tenant hosting of other people's finances.
- Forward projection and scenarios, tax-category rollups.
- Yearly or irregular budgets, carrying what is left of a budget into the next month, and budget alerts.
- Investment performance adjusted for contributions and withdrawals, benchmarks, tax lots.
- Intraday updates and live market prices.
- Natural-language questions answered by the product. A person's own assistant may read the dashboard's numbers through a read-only MCP server, under the limits in ADR-0008; the product itself generates no answers.
- A free-form dashboard builder.

## 10. Constraints

- No fixed launch date.
- No new recurring spend without the maintainer approving the specific cost.
- Reuse an existing open-source dashboard foundation instead of building a component system (ADR-0002).

## 11. Milestones

1. **Synthetic dashboard.** An interactive dashboard over a synthetic household, answering the three day-one questions, with configuration and transaction correction. This milestone also lands the hooks, CI, review agent and eval gate described in `docs/AI-GOVERNANCE.md`.
2. **Public demo.** Milestone 1 deployed with isolated, resettable visitor state.
3. **Private instance.** File import of real statements, two logins, the identity gate, daily refresh.

Each issue states what done looks like as a check that a plausible wrong result would fail.

## 12. Open items

| Item | State |
|---|---|
| Bank aggregator | SimpleFIN Bridge, chosen and its yearly fee approved by the maintainer on 2026-12-03 (ADR-0006). Its coverage of the private instance's institutions, investment providers in particular, is still unconfirmed and is found at the first real sync. |
| Identity gate vendor | Not chosen. A free tier that covers a household exists; confirm before deciding. |
| Demo capacity on the existing cluster | Settled by ADR-0005. Measured with the built image on 2026-12-01: 95 MiB idle, 167 MiB peak with 500 visitors, against a 256 Mi request and 512 Mi limit. |
| Local and hosted model for transaction naming | Hosted: Claude Haiku 5.5 through OpenRouter, chosen by the maintainer on issue #3 and recorded in ADR-0013; its accuracy is what the eval gate measures and holds to the committed baseline. Local: not chosen. |
| PDF statement parsing | May need a second language runtime. Decided when the first real statement is parsed. |
| Demo hostname | `finance.jtrent.dev` (issue #11). |
