# ADR-0005: public demo hosting and visitor isolation

Status: proposed 2026-12-01, in the pull request for issue #11. Decided when the maintainer merges it. Settles the demo-capacity open item of ADR-0002. The sentence in clause 5 naming the fake as the only naming provider is superseded by ADR-0009.

## Context

Milestone 2 puts the synthetic household on the public internet at `finance.jtrent.dev` (REQUIREMENTS.md section 11). ADR-0001 says the demo is interactive but closed: visitors correct transactions, make rules and reconfigure the dashboard, each in isolated, resettable state, with no real connections, uploads or model calls. ADR-0002 says the demo runs on the existing cluster and leaves open whether it fits in the cluster's spare memory, to be measured with the built image.

The cluster is a single k3s node with 4 GB of memory, about half used, already serving another application at a sibling hostname behind ingress-nginx, cert-manager and Cloudflare's proxy. The demo gets a request of at most 256 Mi and a limit of at most 512 Mi. CI reaches the cluster only over a tailnet. The repository is public, so its workflows are readable and its pull requests can come from anyone.

Two mechanisms were tried before this was written, in this pull request's branch: running the application's own database (PGlite) inside the demo process, and keeping one copy of the household per visitor. The first measured about 350 MiB for PGlite alone (its WASM build reserves 128 MiB up front and unpacks its filesystem into memory), leaving no room under the limit. The second does not scale past a few dozen visitors for the same reason.

## Decision

### Visitor state

1. **One shared, frozen snapshot of the synthetic household per process.** The image build seeds a throwaway in-memory database through the same ingestion path as every other instance and writes the result to a file (`scripts/demo-snapshot.ts`). At startup the demo reads that file into frozen objects. The running demo starts no database and writes no file. The bank's record is the same object for every visitor and cannot be changed in place.
2. **Each visitor's changes are an overlay on the snapshot, in memory** (`src/demo/`): their corrections with what each changed, their rules, the readable names and categories that differ from the snapshot, their recurring-charge decisions and their dashboard configuration. Reads merge the overlay over the snapshot; nothing else is copied. The overlay's operations follow the database versions in `src/server/` step for step, and a test runs the same sequence through both and compares the results.
3. **A visitor is a random UUID in an HttpOnly, SameSite=Lax cookie**, set on their first change (and Secure behind HTTPS). Reading the demo creates no state. A cookie that names no live state is treated as a new visitor.
4. **State is bounded.** A visitor idle for 24 hours is dropped. At most 2,000 states are kept, and all states together hold at most 1,000,000 entries; going over either evicts the visitor idle longest. One visitor may hold at most 50 corrections and 20,000 entries, and may only decide on recurring charges that exist in their view. "Start over" drops a visitor's state and cookie at once.
5. **No new input surface.** No upload, no bank connection, no model call: the fake naming provider is the only provider in the code and the image. Free-text fields keep their existing limits (80 characters for a name, 100 for a pattern or a search), and a server action body is capped at 16 KB.
6. **Every page says** the data is synthetic and that changes are the visitor's own and temporary, and links to the repository's new-issue page for feedback.

### Hosting

7. **One container image**, built by CI from Next.js's standalone output: non-root (uid 10001), read-only root filesystem with a writable `/tmp`, demo mode on, the snapshot inside, `/api/health` for readiness and the deploy check (reports the commit it was built from) and `/api/live` for liveness.
8. **Plain Kubernetes manifests in two parts** (`deploy/k8s/`). The maintainer applies `cluster/` once and after any change: the `finance-view` namespace with Pod Security "restricted", a ResourceQuota, a NetworkPolicy that admits only the ingress controller and allows no egress except DNS, the Service, the Ingress for `finance.jtrent.dev` with TLS from `letsencrypt-prod` and a rate limit, and the deploy ServiceAccount. CI applies `app/deployment.yaml` on every deploy.
9. **One replica**, because visitor state lives in the process. A deploy or a restart therefore starts every visitor over, which the page already tells them can happen. A rollout starts the new pod before stopping the old one (`maxUnavailable: 0`), so a pod that never becomes ready leaves the previous version serving; the workflow then rolls the Deployment back.
10. **Memory budget.** The pod requests 256 Mi and is limited to 512 Mi; V8's heap is capped at 256 MiB inside that. During a rollout two pods exist for up to two minutes, so the namespace quota allows exactly two pods' worth (512 Mi requested, 1 Gi limit) and no more.
11. **Deploys run from `.github/workflows/deploy.yml`** on `workflow_run` after CI succeeds on a push to `main`, for the commit CI tested. They push the image CI built and tested to `ghcr.io` and apply it by digest, queue in order and never cancel each other, skip a merge that changes only documentation since the deployed commit, and fail unless the public hostname reports the new commit afterwards.
12. **The deploy credential is a ServiceAccount token limited to Deployments in `finance-view`** (plus reading their ReplicaSets, Pods and Events for the rollout). It cannot read Secrets, change Services, Ingresses, NetworkPolicies or RBAC, or touch any other namespace. It lives in a GitHub environment that only `main` may use, with the tailnet OAuth client. Workflows never run a fork's code with secrets: CI uses none, and the deploy workflow only runs after a push to `main`.

### Measured

With the built image under a 512 MiB container limit, on 2026-12-01:

| | |
|---|---|
| Time from `docker run` to a healthy `/api/health` | 0.8 to 1.0 s |
| Server RSS, idle | 95 MiB |
| Server RSS, peak, 500 visitors each making a correction with a rule, hiding a widget and dismissing a charge | 167 MiB |
| Heap held by the visitor store at its total cap, with every visitor making the broadest possible rule 50 times | about 50 MiB |

CI repeats the first three on every pull request and prints them.

## Consequences

- The demo fits in the cluster's spare memory with room to spare. This settles ADR-0002's demo-capacity open item.
- A visitor's changes cannot reach another visitor or the database, because no code path in demo mode writes to anything shared.
- The overlay duplicates the logic of corrections, undo, decisions and configuration. The parity test is what keeps the two in step, so a change to either side has to keep it passing.
- Visitor state does not survive a deploy or a restart, and the demo cannot run more than one replica. Both are acceptable for a demo that already says its state is temporary.
- The deploy workflow can only change the Deployment. Changing the Ingress, NetworkPolicy, quota or RBAC is a maintainer action.
- Behind Cloudflare's proxy, ingress-nginx sees Cloudflare's addresses unless the controller is told to trust `CF-Connecting-IP`, which is a controller-wide setting that also affects the sibling application. Until then the rate limit is per Cloudflare edge address, not per visitor. The store's caps bound memory either way.

## Rejected

- **PGlite in the demo process.** About 350 MiB before any visitor.
- **A copy of the household's mutable tables per visitor**, in memory or in Postgres. Memory grows with every visitor rather than with what they change.
- **A Postgres server in the namespace.** Another process inside the same 512 Mi, for data that never changes.
- **Replaying each visitor's changes inside a rolled-back database transaction per request.** Reuses the database code exactly, but needs a database in the process (see above) and serialises every request.
- **Visitor state in the browser.** It would make the server trust client-supplied corrections and rules, and every page render would need them sent back.
- **A Helm chart.** Seven small manifests with no per-environment values do not need a templating layer; the one substitution, the image digest, is a `sed` in the workflow.
- **A cluster-wide or long-lived admin kubeconfig in CI.** A public repository's workflow would then be able to reach the neighbouring application.
