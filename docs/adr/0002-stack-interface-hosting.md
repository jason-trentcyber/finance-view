# ADR-0002: stack, interface foundation and hosting

Status: decided 2026-11-30. Hosting mechanisms are open and are settled by spike before they are written down. Demo hosting and demo capacity: settled by ADR-0005. The identity gate in clause 4 and its open item: superseded by ADR-0012, which makes the application's own login the only one.

## Context

One household's data is small. The work that is specific to this product is financial behaviour: ingestion, reconciliation, net-worth history, cashflow rules, recurring-charge detection and readable transactions. Interface components and service plumbing are not where effort should go. There is no budget for new recurring spend.

## Decision

1. **One application.** A single Next.js application in TypeScript (React), with Postgres and Drizzle. Transaction naming runs in-process. There is no separate API service, worker or queue.
2. **Reuse the interface foundation.** shadcn/ui is the component and dashboard base: an existing dashboard shell, charts and data table, MIT-licensed, copied into the repository and restyled. One component set is used throughout.
3. **Widget ordering without a layout library.** Show, hide and reorder is all configuration needs, so no drag-anywhere grid dependency is added.
4. **Hosting.** The public demo runs on an existing cluster that is already paid for. The private instance runs on a separate machine. The private instance is reached at a public URL behind an identity gate, with the application's own login behind that.

## Open

- The identity gate vendor and its configuration.
- Whether the demo fits in the cluster's spare memory, measured with the built image.
- How the private instance is run and backed up on its machine.
- Whether PDF statement parsing needs a second runtime.

## Consequences

- One deployable, one language, one test runner.
- Restyling shadcn/ui is in scope; building components from nothing is not.
- If transaction naming or PDF parsing outgrows the request path, that is a new ADR.

## Rejected

- **A web, API and worker split.** One household does not need a queue or a second service.
- **Tremor.** A good chart set, kept as the alternative if its financial visualisations prove a better fit in a prototype. Mixing two component libraries from the start was rejected.
- **React Grid Layout.** Only justified by free-position dragging, which is out of scope.
- **Tailnet-only access to the private instance.** A household member should not have to toggle a VPN to check a balance.
- **Both instances on one host.** Real data stays off the machine that serves the public.
