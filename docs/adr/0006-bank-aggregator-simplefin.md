# ADR-0006: SimpleFIN Bridge as the bank aggregator

Status: proposed 2026-12-03, in the pull request for issue #33. Decided when the maintainer merges it. Settles the aggregator open item of ADR-0003 and changes the order in its clause 1: the aggregator adapter is built before file import.

## Context

ADR-0003 made an aggregator an optional adapter behind the ingestion interface and left open which one, to be chosen after its coverage of the private instance's institutions had been confirmed. It also put file import first.

The private instance's goal is one view of all of the household's accounts for both of its users (REQUIREMENTS.md sections 2 and 3). File import would need a parser per institution and a person downloading statements for every refresh, and none of it is built. The maintainer chose SimpleFIN Bridge on 2026-12-03 and approved its cost, to get most accounts in through one adapter.

The choice was made before coverage was confirmed, which is the order ADR-0003 asked to avoid. The maintainer accepted that: what the Bridge reaches is found out at the first real sync, and accounts it cannot reach are left out for now.

## Decision

1. **SimpleFIN Bridge is the aggregator**, as a source behind the same ingestion interface as every other (`src/ingest/simplefin.ts`, `src/ingest/simplefin-sync.ts`). It is used by a private instance only. The public demo contains none of it: `scripts/check-container.sh` fails the image if it does.
2. **It is read-only.** The protocol offers no way to move money, which ADR-0001 requires. The only requests are one POST that claims a setup token and GET `/accounts`.
3. **The cost is the Bridge's subscription, about 15 US dollars a year at the time of writing**, to be confirmed at sign-up. The maintainer approved it as the recurring cost REQUIREMENTS.md section 10 asks approval for.
4. **The credential is the access URL**, which carries a user name and password. It is kept in a file outside the repository, readable by its owner only, and named by an environment variable; a path inside the repository is refused. It is sent as a header and is struck from anything thrown or printed.
5. **A year on first sync, in windows of at most 45 days.** The Bridge refuses a range longer than 90 days in one request and allows about 24 requests a day; at the first real sync it also reported a range longer than 45 days as a problem and said it may cap it, so 45 is the window. A year is nine requests. Later syncs ask for the days since the last one, overlapping it by a week. How far back each institution goes varies; an account that comes back with less than a year is reported.
6. **Everything is fetched before anything is written**, so a failed request imports nothing. Importing a transaction that is already here changes nothing.
7. **A problem the Bridge reports for one institution does not stop the others.** What arrived is imported, the problem is reported in the Bridge's words, and the next sync asks for the same days again.
8. **A person says what each account is before it is imported.** The Bridge does not say whether an account is a checking account or a card, and that decides whether its balance is owned or owed. The first sync writes a guess for each account to a file outside the repository and imports nothing until that file has been checked.
9. **What is owed is stored as a positive amount.** The Bridge is expected to report a card's or loan's debt as a negative balance; the balance is stored with its sign turned, as this product stores every liability. Transactions are stored as received (ADR-0003 clause 4). The expectation about the sign is checked against real accounts at the first sync, not before.
10. **Amounts are parsed from the Bridge's decimal strings into integer cents without floating point.** A fraction of a cent is refused, not rounded.
11. **Pending transactions are skipped** until they post, because their amount and identifier can still change.
12. **Real accounts are never synced into the synthetic household's database.** The sync refuses a database carrying the synthetic marker.

## Open

- Which of the household's institutions the Bridge reaches, investment providers in particular. Found at the first real sync.
- Holdings and positions. The Bridge can report them for some institutions; this adapter imports balances and transactions only.
- Scheduling the daily sync. The command exists; nothing runs it yet.

## Consequences

- A private instance now depends on a vendor and sends that vendor nothing but requests for its own data. The Bridge, and the data provider behind it, hold the household's bank logins. That is a data processor ADR-0003 said a maintainer must choose knowingly.
- The product no longer works with no vendor account in practice until file import is built, although the ingestion interface still allows it.
- A typed-in account type is a new way to be wrong about net worth: a card marked as checking counts its debt as money. The file is the place to correct it.
- A sync that keeps reporting a problem keeps asking for a growing range, up to a year. A problem that lasts longer than a year loses the days beyond it.

## Rejected

- **Plaid and similar aggregators.** A higher cost, an application that needs production approval, and a credential that can be granted more than read access.
- **File import only.** A parser per institution and a manual download for every refresh, for a household that wants one view of everything.
- **Guessing account types without asking.** One wrong guess silently inverts a balance.
- **Stopping the whole sync when one institution reports a problem.** One bank that needs signing in to again would hold back every other account.
