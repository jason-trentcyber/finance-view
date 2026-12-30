# Architecture decision records

One file per decision: context, decision, consequences, rejected alternatives.

A decided ADR's text is not edited. To change a decision, add a new ADR that references the old one, and add a status pointer to the old one's row and status line. The pointer is the only thing ever added to a decided ADR.

An ADR records what was decided and why. A mechanism is tried in a throwaway spike before it is written as decided; until then the ADR names it as open.

| # | Title | Status |
|---|---|---|
| 0001 | Product boundaries: read-only, one household per instance, public repository with synthetic data | decided; category budgets added to the scope in clause 5 by ADR-0011 |
| 0002 | Stack, interface foundation and hosting | decided; demo hosting and demo capacity settled by ADR-0005; the identity gate in clause 4 superseded by ADR-0012; private-instance hosting open |
| 0003 | Data in and readable transactions | decided; aggregator settled, and the order of clause 1 changed, by ADR-0006; rejection of natural-language questions narrowed by ADR-0008; hosted model chosen by ADR-0013; local model open |
| 0004 | AI-first delivery method | decided |
| 0005 | Public demo hosting and visitor isolation | proposed in the pull request for #11; decided on merge; the only-provider sentence in clause 5 superseded by ADR-0009 |
| 0006 | SimpleFIN Bridge as the bank aggregator | decided; the window in clause 5 superseded by ADR-0007 |
| 0007 | SimpleFIN is asked for 45 days at a time | proposed in the pull request for #37; decided on merge |
| 0008 | An MCP server answers with the product's own numbers, read-only | proposed in the pull request for #79; decided on merge; open items settled by ADR-0010 |
| 0009 | A fixed list may name transactions in the image; nothing that calls a model or the network may | proposed in the pull request for #59; decided on merge; the test named in decision 3 superseded by ADR-0013 |
| 0010 | How the MCP server's connection is read-only, and how the demo serves it | proposed in the pull request for #80; decided on merge |
| 0011 | A monthly amount per category, and the month against it | proposed in the pull request for #87; decided on merge |
| 0012 | The private instance's own login is its only one | proposed in the pull request for #77; decided on merge |
| 0013 | A hosted model may name what the rules and the list cannot, on a private instance that opts in | proposed in the pull request for #3; decided on merge |
