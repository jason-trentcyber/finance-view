# ADR-0007: SimpleFIN is asked for 45 days at a time

Status: proposed 2026-12-04, in the pull request for issue #37. Decided when the maintainer merges it. Supersedes the window length and request count in clause 5 of ADR-0006; the rest of that clause and that ADR stand.

## Context

ADR-0006 clause 5 set the window at 90 days, the longest range the Bridge accepts in one request, which made a year five requests.

The first real sync, on 2026-12-04, asked for 90 days at a time. The Bridge returned the data with one problem in its error list: "Requested date range exceeds recommended range of 45 days. In the future, this may be capped."

ADR-0006 clause 7 treats a reported problem as a reason to ask for the same days again. With 90-day windows the message comes back on every sync, so no sync counts as clean, the marker never moves, and the year is asked for again every day.

## Decision

1. **A window is at most 45 days.** A year on first sync is nine requests, against a quota of about 24 a day.
2. Nothing else in ADR-0006 changes. Later syncs still ask for the days since the last one, overlapping it by a week, which is one request.

## Open

- Whether 45 days exactly clears the Bridge's message is known only after the next real sync. If the Bridge counts the range differently, the window gets shorter, not the rule in ADR-0006 clause 7 weaker.

## Consequences

- A first sync, and any sync after an account is added, uses nine of the day's requests. Two of those in a day fit; three do not.
- If the Bridge does cap the range later, as its message says it may, this window is already inside the cap.

## Rejected

- **Treating that one message as a notice and not a problem.** It would mean matching on the Bridge's wording, and a sync that ignores what the Bridge reports is the thing clause 7 exists to prevent.
- **Keeping 90 days.** Every sync would report a problem and re-ask for the year.
