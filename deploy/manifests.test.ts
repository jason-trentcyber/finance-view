import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Milestone 2, checks 7 and 10: the values the issue fixes, read from the manifests
// themselves so that an edit that loosens one fails here. kubeconform checks the schema in CI.

const read = (f: string) => readFileSync(path.join(__dirname, "k8s", f), "utf8");
const docs = (f: string) => read(f).split(/^---$/m);

describe("the deployment", () => {
  const d = read("app/deployment.yaml");
  it("requests at most 256Mi and is limited to at most 512Mi", () => {
    expect(d).toMatch(/requests:\n\s+cpu: 50m\n\s+memory: 256Mi\n\s+limits:\n\s+memory: 512Mi/);
    expect(d.match(/memory:/g)).toHaveLength(2);
  });
  it("runs non-root on a read-only root filesystem with no privileges and no service account token", () => {
    for (const line of ["runAsNonRoot: true", "runAsUser: 10001", "readOnlyRootFilesystem: true", "allowPrivilegeEscalation: false", "drop: [ALL]", "automountServiceAccountToken: false", "type: RuntimeDefault"]) {
      expect(d).toContain(line);
    }
  });
  it("has startup, readiness and liveness probes, and keeps the old pod until the new one is ready", () => {
    expect(d).toMatch(/startupProbe:\n\s+httpGet:\n\s+path: \/api\/health/);
    expect(d).toMatch(/readinessProbe:\n\s+httpGet:\n\s+path: \/api\/health/);
    expect(d).toMatch(/livenessProbe:\n\s+httpGet:\n\s+path: \/api\/live/);
    expect(d).toMatch(/maxUnavailable: 0/);
    expect(d).toMatch(/replicas: 1\n/);
    expect(d).toMatch(/image: IMAGE\n/);
  });
});

describe("the namespace's own boundaries", () => {
  it("allows no egress except DNS to the cluster's DNS pods", () => {
    const n = read("cluster/networkpolicy.yaml");
    expect(n).toMatch(/podSelector: \{\}\n\s+policyTypes: \[Ingress, Egress\]/);
    const egress = n.slice(n.indexOf("egress:"));
    expect(egress.match(/- to:/g)).toHaveLength(1);
    expect(egress.match(/port: (\d+)/g)).toEqual(["port: 53", "port: 53"]);
    expect(egress).toContain("k8s-app: kube-dns");
  });
  it("serves finance.jtrent.dev with TLS from letsencrypt-prod and a rate limit", () => {
    const i = read("cluster/ingress.yaml");
    expect(i).toContain("cert-manager.io/cluster-issuer: letsencrypt-prod");
    expect(i).toMatch(/nginx\.ingress\.kubernetes\.io\/limit-rps: "\d+"/);
    expect(i).toMatch(/hosts: \[finance\.jtrent\.dev\]/);
    expect(i).toMatch(/- host: finance\.jtrent\.dev/);
  });
  it("caps the namespace at two pods' worth of memory, the most a rollout needs", () => {
    const q = read("cluster/quota.yaml");
    expect(q).toContain("requests.memory: 512Mi");
    expect(q).toContain("limits.memory: 1Gi");
    expect(q).toContain('pods: "2"');
  });
  it("enforces Pod Security restricted", () => {
    expect(read("cluster/namespace.yaml")).toContain("pod-security.kubernetes.io/enforce: restricted");
  });
});

describe("check 10: the deploy credential", () => {
  const rbac = docs("cluster/deployer-rbac.yaml");
  const role = rbac.find((x) => /kind: Role\n/.test(x))!;
  it("is a namespaced Role, never a ClusterRole or ClusterRoleBinding", () => {
    for (const f of ["cluster/deployer-rbac.yaml", "cluster/namespace.yaml", "cluster/quota.yaml", "cluster/networkpolicy.yaml", "cluster/service.yaml", "cluster/ingress.yaml", "app/deployment.yaml"]) {
      expect(read(f)).not.toMatch(/kind: Cluster(Role|RoleBinding)/);
    }
    for (const doc of rbac) expect(doc).toMatch(/namespace: finance-view/);
  });
  it("can touch Deployments and read their rollout, and nothing else", () => {
    const resources = [...role.matchAll(/resources: \[([^\]]+)\]/g)].map((m) => m[1]);
    expect(resources).toEqual(["deployments", "replicasets", "pods, events", "pods/log"]);
    expect(role).not.toMatch(/secrets|services|ingresses|networkpolicies|roles|"\*"/);
    const verbs = [...role.matchAll(/verbs: \[([^\]]+)\]/g)].map((m) => m[1]);
    expect(verbs).toEqual(["get, list, watch, create, update, patch", "get, list, watch", "get, list, watch", "get"]);
  });
});
