# Deploying the public demo

How `finance.jtrent.dev` is run, and the one-time steps only the maintainer can take. The decisions behind it are in [ADR-0005](adr/0005-demo-hosting-and-visitor-isolation.md).

## How a deploy happens

1. A pull request merges to `main`. CI runs on the merge commit: lint, tests, the production build, the browser tests, and the container image job, which builds the image, checks it, runs the browser tests and a 500-visitor load test against the running container, and saves the tested image as an artifact.
2. When CI succeeds, `.github/workflows/deploy.yml` starts for the same commit. It asks the live demo which commit it serves and does nothing if only documentation changed since then.
3. Otherwise it pushes the tested image to `ghcr.io/jason-trentcyber/finance-view:sha-<commit>`, joins the tailnet, applies `deploy/k8s/app/deployment.yaml` with the image's digest, and waits for the rollout. A rollout that does not become ready is rolled back; the previous pod kept serving throughout.
4. It then polls `https://finance.jtrent.dev/api/health` until it reports the new commit, and fails after five minutes if it does not.

Deploys queue one behind another and never cancel each other.

What the workflow can change: the `finance-view` Deployment, nothing else. Everything in `deploy/k8s/cluster/` is applied by the maintainer.

## One-time setup

Run these from a checkout of `main` on a machine whose `kubectl` has cluster-admin on the k3s node. Replace the two values in angle brackets.

### 1. Check the cluster matches what the manifests assume

```bash
kubectl get ns ingress-nginx --show-labels
```

```bash
kubectl -n kube-system get pods -l k8s-app=kube-dns
```

```bash
kubectl get clusterissuer letsencrypt-prod
```

```bash
kubectl get ingressclass
```

The NetworkPolicy admits traffic from the namespace labelled `kubernetes.io/metadata.name: ingress-nginx` and allows DNS to pods labelled `k8s-app: kube-dns` in `kube-system`. The Ingress uses class `nginx`. If any of these differ, change `deploy/k8s/cluster/networkpolicy.yaml` or `ingress.yaml` in a pull request first.

k3s enforces NetworkPolicy unless it was started with `--disable-network-policy`. To confirm:

```bash
ps -ef | grep -o -- '--disable-network-policy' || echo "network policy is enforced"
```

### 2. DNS

In Cloudflare, add a proxied record for `finance.jtrent.dev` pointing where the sibling hostname points, with the same SSL/TLS mode.

### 3. Apply the namespace, its boundaries, the Service, the Ingress and the deploy identity

```bash
kubectl apply --dry-run=server -k deploy/k8s/cluster
```

```bash
kubectl apply -k deploy/k8s/cluster
```

Apply it again the same way whenever a pull request changes `deploy/k8s/cluster/`.

### 4. Make the deploy kubeconfig

The ServiceAccount `deployer` can only change Deployments in `finance-view`. Its token is in the Secret `deployer-token`. The API server address is the node's tailnet name or `100.x` address, because CI reaches the cluster only over the tailnet.

```bash
SERVER=https://<node tailnet name or 100.x address>:6443
```

```bash
umask 077 && mkdir -p ~/fv-deployer && cd ~/fv-deployer
```

```bash
kubectl -n finance-view get secret deployer-token -o jsonpath='{.data.ca\.crt}' | base64 -d > ca.crt
```

```bash
KUBECONFIG=./kubeconfig kubectl config set-cluster k3s --server="$SERVER" --certificate-authority=ca.crt --embed-certs=true
```

```bash
KUBECONFIG=./kubeconfig kubectl config set-credentials deployer --token="$(kubectl -n finance-view get secret deployer-token -o jsonpath='{.data.token}' | base64 -d)"
```

```bash
KUBECONFIG=./kubeconfig kubectl config set-context deployer --cluster=k3s --user=deployer --namespace=finance-view
```

```bash
KUBECONFIG=./kubeconfig kubectl config use-context deployer
```

Check that it can do what a deploy needs and nothing more. The first should list only deployments, replicasets, pods, pods/log and events; the rest should all print `no`.

```bash
KUBECONFIG=./kubeconfig kubectl auth can-i --list -n finance-view
```

```bash
KUBECONFIG=./kubeconfig kubectl auth can-i get secrets -n finance-view
```

```bash
KUBECONFIG=./kubeconfig kubectl auth can-i create ingresses -n finance-view
```

```bash
KUBECONFIG=./kubeconfig kubectl auth can-i patch networkpolicies -n finance-view
```

```bash
KUBECONFIG=./kubeconfig kubectl auth can-i get pods -n kube-system
```

```bash
KUBECONFIG=./kubeconfig kubectl auth can-i patch deployments --all-namespaces
```

If `kubectl` over the tailnet address fails with a certificate error, the k3s server certificate does not name that address. Add it under `tls-san:` in `/etc/rancher/k3s/config.yaml` on the node and restart k3s.

### 5. Tailscale

In the tailnet policy, add a `tag:ci` owned by admins and allow it to reach only the API server port:

```json
"tagOwners": { "tag:ci": ["autogroup:admin"] },
"grants": [{ "src": ["tag:ci"], "dst": ["<the node's tag or name>"], "ip": ["tcp:6443"] }]
```

Then create an OAuth client with the `auth_keys` write scope, limited to `tag:ci`. CI nodes it creates are ephemeral.

### 6. GitHub: an environment only `main` can use, and its secrets

```bash
gh api -X PUT repos/jason-trentcyber/finance-view/environments/demo -F 'deployment_branch_policy[protected_branches]=false' -F 'deployment_branch_policy[custom_branch_policies]=true'
```

```bash
gh api -X POST repos/jason-trentcyber/finance-view/environments/demo/deployment-branch-policies -f name=main -f type=branch
```

```bash
gh secret set TS_OAUTH_CLIENT_ID --env demo --repo jason-trentcyber/finance-view
```

```bash
gh secret set TS_OAUTH_SECRET --env demo --repo jason-trentcyber/finance-view
```

```bash
base64 -w0 ~/fv-deployer/kubeconfig | gh secret set FINANCE_VIEW_KUBECONFIG --env demo --repo jason-trentcyber/finance-view
```

```bash
rm -rf ~/fv-deployer
```

`gh secret set` prompts for the first two values, so they never appear in shell history.

### 7. The first deploy

Merge the pull request. The deploy workflow pushes the first image and creates the Deployment.

A new `ghcr.io` package is private, so the cluster cannot pull it yet and the first run fails at the rollout. Then, in the package's settings on GitHub (Your profile, Packages, `finance-view`, Package settings), change its visibility to public, and re-run the failed deploy:

```bash
gh api "repos/jason-trentcyber/finance-view/actions/workflows/deploy.yml/runs?per_page=1" --jq '.workflow_runs[0].id'
```

```bash
gh api -X POST repos/jason-trentcyber/finance-view/actions/runs/<run id>/rerun-failed-jobs
```

If the package should stay private, create an image pull secret in `finance-view` instead and add `imagePullSecrets` to `deploy/k8s/app/deployment.yaml` in a pull request.

Check it from anywhere:

```bash
curl -s https://finance.jtrent.dev/api/health
```

## Optional: per-visitor rate limiting behind Cloudflare

The Ingress limits each client address to 10 requests a second (bursts of 50) and 30 connections. Behind Cloudflare's proxy, ingress-nginx sees Cloudflare's addresses, so the limit applies per Cloudflare edge rather than per visitor. Making ingress-nginx trust `CF-Connecting-IP` from Cloudflare's published ranges fixes that, but it is a controller-wide setting that also changes what the sibling application sees, so it is left to the maintainer. The demo's memory is bounded by its own caps either way (ADR-0005).

## Rotating the deploy credential

```bash
kubectl -n finance-view delete secret deployer-token && kubectl apply -k deploy/k8s/cluster
```

Then repeat step 4 and the last `gh secret set` in step 6.

## Running the image locally

```bash
docker build --build-arg FV_VERSION=$(git rev-parse HEAD) -t finance-view .
```

```bash
docker run --rm --read-only --tmpfs /tmp --memory 512m -p 3000:3000 finance-view
```

```bash
NAME=fv PORT=3300 scripts/check-container.sh finance-view $(git rev-parse HEAD)
```

```bash
E2E_BASE_URL=http://127.0.0.1:3300 npm run test:e2e
```

```bash
npx tsx scripts/demo-load-test.ts --url http://127.0.0.1:3300 --visitors 500 --container fv
```
