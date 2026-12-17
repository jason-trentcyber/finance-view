# ADR-0011: a monthly amount per category, and the month against it

Status: proposed 2026-12-16, in the pull request for issue #87. Decided when the maintainer merges it. Brings one item of REQUIREMENTS.md section 9, "category budgets and budget-against-actual", into scope under the limits below, and adds it to the day-one scope of ADR-0001 clause 5. Everything else in ADR-0001 stands.

## Context

The scope settled on 2026-11-30 took monthly cashflow as income against spending, with trends and a category breakdown, and left category budgets out. ADR-0001 says everything in section 9 stays out until a later ADR brings it in.

The private instance now holds several years of the household's own history, and the maintainer wants to use it day to day. The dashboard shows what was spent and never what was meant to be spent, so it cannot answer the question asked on an ordinary day: how much of this month's groceries is left. The maintainer asked on 2026-12-16 for that to be in scope.

The risk a budget adds is a second set of figures. If "spent" on the budget were worked out separately from cashflow, the two would drift, and a transfer or a card payment counted on one page and not the other is the kind of wrong number this product exists to avoid.

## Decision

1. **A household may set a monthly amount for a spending category.** Income, transfers, card payments and loan payments have no budget. A category with no amount has no budget and is shown as such, not as a budget of zero.
2. **Spent is cashflow's figure.** A category's spent amount for the month is the one `computeCashflow` gives for it, from the same code and the same rules in REQUIREMENTS.md section 4: a transfer between the household's own accounts and a payment to its own card are not spending, and a refund reduces its category. The budget works nothing out a second way.
3. **Over is shown, not hidden.** What is left is the amount less spent and may be negative. It is never clamped to zero.
4. **Spending with no category is shown beside the budgets, in none of them**, so a month that looks under budget is not taken at face value while transactions wait for review.
5. **A suggestion is only a suggestion.** Each category offers its own average over the last twelve complete months. The month under way is never part of the average. Nothing is stored until a person saves it, and no model is asked anything.
6. **Budgets are the household's.** Every account counts towards them; the dashboard's saved account filter does not apply. They are stored in their own table and are not part of the bank record.
7. **Setting an amount is a write like a correction or a rule.** It is made in the web interface, is not offered through MCP (ADR-0008 clause 4), and falls under whatever member authorisation the private instance's login brings (#77, #78). On the demo a visitor's amounts live in that visitor's bounded state (ADR-0005) and are no one else's.
8. **Nothing here moves money** (ADR-0001 clause 1). A budget is a number the household compares its spending with.

## Not brought in

Yearly or irregular budgets, carrying what is left into the next month, alerts, and forward projection stay out of scope. Each would be a later ADR.

## Consequences

- The product can say what is left of a category this month, which is what makes it usable as a daily budget.
- A budget is only as good as the categories under it. On an instance with many transactions waiting for review, the uncategorised figure will be large and the budgets will read low until they are named.
- A mistake in a budget's spent figure is a mistake in cashflow, caught by the tests cashflow already has, plus the budget's own.
- The household gains one more thing a member can change. Until the private instance has a login, anyone who can reach it can change it, as with corrections and rules today.

## Rejected

- **Changing REQUIREMENTS.md alone.** ADR-0001 requires an ADR to bring a section 9 item in, and the limits above need a place to be written down.
- **A separate spending calculation for budgets.** Two figures for the same thing drift.
- **Setting amounts automatically from the average.** A budget is what the household means to spend, and the product should not decide that.
- **A dashboard widget in the same change.** The dashboard is fitted to one screen; a widget is an ordinary product change later if it is wanted.
- **Rollover and yearly budgets now.** They need decisions about what a month owes the next that nobody has asked for yet.
