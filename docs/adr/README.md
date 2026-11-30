# Architecture decision records

One file per decision: context, decision, consequences, rejected alternatives.

A decided ADR's text is not edited. To change a decision, add a new ADR that references the old one, and add a status pointer to the old one's row and status line. The pointer is the only thing ever added to a decided ADR.

An ADR records what was decided and why. A mechanism is tried in a throwaway spike before it is written as decided; until then the ADR names it as open.

| # | Title | Status |
|---|---|---|
| 0001 | Product boundaries: read-only, one household per instance, public repository with synthetic data | decided |
| 0002 | Stack, interface foundation and hosting | decided; hosting mechanisms open |
| 0003 | Data in and readable transactions | decided; aggregator and model choice open |
| 0004 | AI-first delivery method | decided |
