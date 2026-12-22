import assert from "node:assert/strict";
import test from "node:test";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { promisify } from "node:util";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Observer, FileObserverEvidence } from "../src/agents/observer.js";
import { RESOURCE_KINDS, type KubeClientPort, type KubernetesResource, type ListedResources, type NamespaceIdentity, type ResourceKind, type RulesResult, type RuleResource, type AccessReviewInput, type WatchEvent } from "../src/collectors/kube-port.js";
import { ObservationStore } from "../src/storage/observer-store.js";
import { diffResources } from "../src/engine/normalize.js";
import { loadOwnershipRules, matchOwnership, observedChangeReason, observedManagers } from "../src/engine/ownership.js";

const execFile = promisify(execFileCallback);
const sampleDeploymentYaml = `apiVersion: apps/v1
kind: Deployment
metadata:
  name: web
  namespace: app
spec:
  replicas: 2
  selector:
    matchLabels: { app: web }
  template:
    metadata:
      labels: { app: web }
    spec:
      containers:
        - name: web
          image: example/web:v1
`;
function deployment(replicas = 2): KubernetesResource {
  return {
    apiVersion: "apps/v1", kind: "Deployment",
    metadata: { name: "web", namespace: "app", generation: 5, resourceVersion: "rv-2", uid: "uid-2" } as KubernetesResource["metadata"],
    spec: { replicas, selector: { matchLabels: { app: "web" } }, template: { metadata: { labels: { app: "web" } }, spec: { containers: [{ name: "web", image: "example/web:v1" }] } } },
    status: { readyReplicas: 2 },
  };
}

class FakeKube implements KubeClientPort {
  resources: KubernetesResource[] = [deployment()];
  failLists = false;
  writable = false;
  podMetricsEnabled = false;
  healthServiceEnabled = false;
  watches = 0;
  #sentGone = false;
  contextInfo() { return { context: "test", server: "https://127.0.0.1:6443", user: "observer" }; }
  async getNamespace(name: string): Promise<NamespaceIdentity | undefined> { return name === "app" ? { name, uid: "namespace-uid" } : undefined; }
  async listResources(kind: ResourceKind, namespace: string): Promise<ListedResources> {
    if (this.failLists) throw new Error("fake collection unavailable");
    return { items: this.resources.filter((item) => item.kind === kind && item.metadata.namespace === namespace), resourceVersion: "rv-current" };
  }
  async listPods(): Promise<readonly KubernetesResource[]> {
    if (this.failLists) throw new Error("fake pod metrics unavailable");
    return [{ apiVersion: "v1", kind: "Pod", metadata: { name: "web-1", namespace: "app" }, status: { containerStatuses: [{ restartCount: 2 }] } }];
  }
  async getServiceProxy(): Promise<string> { return "healthy"; }
  async reviewRules(_namespace: string): Promise<RulesResult> {
    const rules: RuleResource[] = RESOURCE_KINDS.map((kind) => ({
      apiGroups: [kind === "Deployment" || kind === "StatefulSet" ? "apps" : kind === "Ingress" ? "networking.k8s.io" : kind === "HorizontalPodAutoscaler" ? "autoscaling" : ""],
      resources: [kind === "Deployment" ? "deployments" : kind === "StatefulSet" ? "statefulsets" : kind === "Service" ? "services" : kind === "ConfigMap" ? "configmaps" : kind === "Ingress" ? "ingresses" : "horizontalpodautoscalers"],
      verbs: ["get", "list", "watch"],
    }));
    if (this.podMetricsEnabled) rules.push({ apiGroups: [""], resources: ["pods"], verbs: ["get", "list", "watch"] });
    if (this.healthServiceEnabled) rules.push({ apiGroups: [""], resources: ["services/proxy"], resourceNames: ["web"], verbs: ["get"] });
    return { incomplete: false, resourceRules: rules, nonResourceRuleCount: 0 };
  }
  async reviewAccess(input: AccessReviewInput): Promise<boolean> {
    if (["create", "update", "patch", "delete"].includes(input.verb)) return this.writable;
    return input.resource === "namespaces" ? input.resourceName === "app" : true;
  }
  async watchResources(_kind: ResourceKind, _namespace: string, _resourceVersion: string, signal: AbortSignal, _onEvent: (event: WatchEvent) => void): Promise<"closed" | "gone"> {
    this.watches += 1;
    if (!this.#sentGone) { this.#sentGone = true; return "gone"; }
    if (signal.aborted) return "closed";
    return new Promise((resolve) => signal.addEventListener("abort", () => resolve("closed"), { once: true }));
  }
}

async function setup(manifest = sampleDeploymentYaml) {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-observer-"));
  const repository = join(root, "repo");
  await (await import("node:fs/promises")).mkdir(join(repository, "k8s"), { recursive: true });
  await writeFile(join(repository, "k8s", "resource.yaml"), manifest);
  await execFile("git", ["init", "--initial-branch=main", repository]);
  await execFile("git", ["-C", repository, "add", "."]);
  await execFile("git", ["-C", repository, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-m", "fixture"]);
  const stateDir = join(root, "private");
  const store = new ObservationStore(join(stateDir, "observer.sqlite"));
  const evidence = new FileObserverEvidence(stateDir);
  const kube = new FakeKube();
  const observer = new Observer(kube, store, evidence);
  return { root, repository, stateDir, store, evidence, kube, observer, input: { repository, branch: "main", manifestPath: "k8s", contextName: "test", namespaces: ["app"], runId: "run-test" } };
}

test("normalization ignores Kubernetes server noise and emits stable exact paths for real changes", () => {
  const desired = deployment();
  const noisy = { ...desired, metadata: { ...desired.metadata, generation: 99, resourceVersion: "another", uid: "another" } as KubernetesResource["metadata"], status: { readyReplicas: 0 } };
  assert.deepEqual(diffResources([desired], [noisy]), []);
  const first = diffResources([desired], [deployment(3)]);
  const second = diffResources([desired], [deployment(3)]);
  assert.deepEqual(first.map((finding) => finding.fieldPath), ["spec.replicas"]);
  assert.equal(first[0]?.desiredHash, second[0]?.desiredHash);
  assert.equal(first[0]?.liveHash, second[0]?.liveHash);
});

test("normalizer reports nested, missing, and unmanaged resources and canonicalizes quantities", () => {
  const observed = deployment();
  const spec = observed.spec as Record<string, unknown>;
  const template = spec.template as Record<string, unknown>;
  const podSpec = (template.spec as Record<string, unknown>);
  const containers = podSpec.containers as Record<string, unknown>[];
  const first = containers[0];
  assert.ok(first);
  first.image = "example/web:v2";
  assert.deepEqual(diffResources([deployment()], [observed]).map((finding) => finding.fieldPath), ["spec.template.spec.containers[0].image"]);
  assert.equal(diffResources([deployment()], [])[0]?.changeClass, "MISSING_LIVE");
  assert.equal(diffResources([], [deployment()])[0]?.changeClass, "UNMANAGED_LIVE");
  const quantity = (value: string): KubernetesResource => ({ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web", namespace: "app" }, spec: { resources: { limits: { memory: value } } } });
  assert.deepEqual(diffResources([quantity("1Gi")], [quantity("1024Mi")]), []);
});

test("ownership rules classify managed-field evidence and observed change reasons", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-ownership-"));
  const path = join(root, "ownership.yaml");
  try {
    await writeFile(path, "rules:\n  - id: deployment-replicas\n    kind: Deployment\n    namespace: app\n    name: web\n    fieldPath: spec.replicas\n    expectedManager: deployment-controller\n  - id: placeholder\n    kind: Deployment\n    fieldPath: spec.template.spec.containers[0].image\n    expectedManager: __REPLACE_ME__\n");
    const rules = await loadOwnershipRules(path);
    const resource = { ...deployment(), metadata: { name: "web", namespace: "app", annotations: { "driftcourt.io/change-reason": " approved hotfix " }, managedFields: [{ manager: "deployment-controller", operation: "Apply", time: "2026-01-01T00:00:00Z" }] } };
    const matches = matchOwnership(resource, "spec.replicas", rules);
    assert.equal(matches[0]?.status, "MATCHED");
    assert.deepEqual(matchOwnership(resource, "spec.template.spec.containers[0].image", rules).map((match) => match.status), ["PLACEHOLDER"]);
    assert.equal(matchOwnership(resource, "spec.replicas", [{ id: "wrong", kind: "Service", fieldPath: "spec.replicas", expectedManager: "x" }]).length, 0);
    assert.equal(observedChangeReason(resource), "approved hotfix");
    assert.equal(observedChangeReason(deployment()), undefined);
    assert.equal(observedManagers(resource)[0]?.manager, "deployment-controller");
    assert.equal(observedManagers({ ...deployment(), metadata: { name: "web", namespace: "app", managedFields: [{ operation: "Update" }] } }).length, 0);
    await writeFile(path, "rules: invalid\n");
    await assert.rejects(loadOwnershipRules(path), /rules must be an array/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("observer persists clean and drift scans with stable finding identity and increasing occurrence", async () => {
  const fixture = await setup();
  try {
    const clean = await fixture.observer.scan(fixture.input, new Date("2026-01-01T00:00:00Z"));
    assert.equal(clean.observation.status, "CLEAN");
    assert.equal(clean.findings.length, 0);
    fixture.kube.resources = [deployment(3)];
    const drift1 = await fixture.observer.scan(fixture.input, new Date("2026-01-01T00:01:00Z"));
    const drift2 = await fixture.observer.scan(fixture.input, new Date("2026-01-01T00:02:00Z"));
    assert.equal(drift1.observation.status, "DRIFT");
    assert.equal(drift1.findings[0]?.fieldPath, "spec.replicas");
    assert.equal(drift1.findings[0]?.manifestFile, "k8s/resource.yaml");
    assert.equal(drift1.findings[0]?.findingId, drift2.findings[0]?.findingId);
    assert.equal(drift2.findings[0]?.occurrences, 2);
    assert.equal(drift2.findings[0]?.version, 1);
    fixture.kube.resources = [deployment(4)];
    const revised = await fixture.observer.scan(fixture.input, new Date("2026-01-01T00:03:00Z"));
    const repeatedRevision = await fixture.observer.scan(fixture.input, new Date("2026-01-01T00:04:00Z"));
    assert.equal(revised.findings[0]?.version, 2);
    assert.equal(revised.findings[0]?.previousFindingId, drift1.findings[0]?.findingId);
    assert.equal(repeatedRevision.findings[0]?.previousFindingId, drift1.findings[0]?.findingId);
    assert.equal(fixture.store.observations("run-test").length, 5);
    assert.equal(fixture.store.findings().length, 2);
    assert.equal(fixture.store.schemaVersion(), 1);
    const chains = await fixture.evidence.verify();
    assert.ok(Object.values(chains).every((chain) => chain.valid));
    const observations = JSON.parse(await readFile(join(fixture.stateDir, "observations.jsonl"), "utf8").then((text) => text.trim().split("\n")[0] ?? "null")) as { agent: string; kind: string; seq: number; hash: string };
    assert.equal(observations.agent, "observer");
    assert.equal(observations.kind, "observation");
    assert.equal(observations.seq, 1);
    assert.match(observations.hash, /^[a-f0-9]{64}$/);
    assert.deepEqual((await stat(join(fixture.stateDir, "observations.jsonl"))).mode & 0o777, 0o600);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("observer marks failed collection unavailable, not clean, and persists the result", async () => {
  const fixture = await setup();
  try {
    fixture.kube.failLists = true;
    const result = await fixture.observer.scan(fixture.input);
    assert.equal(result.observation.status, "UNAVAILABLE");
    assert.match(result.observation.reason ?? "", /all configured Kubernetes collections failed/);
    assert.equal(fixture.store.observations("run-test")[0]?.status, "UNAVAILABLE");
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("observer refuses a writable identity before resource collection", async () => {
  const fixture = await setup();
  try {
    fixture.kube.writable = true;
    const result = await fixture.observer.scan(fixture.input);
    assert.equal(result.observation.status, "UNAVAILABLE");
    assert.match(result.observation.reason ?? "", /may create/);
    assert.equal(result.resourceVersions["app/Deployment"], undefined);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("observer collects health and workload metrics while redacting sensitive ConfigMap values", async () => {
  const manifest = `${sampleDeploymentYaml}---
apiVersion: v1
kind: ConfigMap
metadata: { name: settings, namespace: app }
data:
  password: "config-canary-value"
`;
  const fixture = await setup(manifest);
  try {
    fixture.kube.podMetricsEnabled = true;
    fixture.kube.healthServiceEnabled = true;
    fixture.kube.resources.push({ apiVersion: "v1", kind: "ConfigMap", metadata: { name: "settings", namespace: "app" }, data: { password: "live-canary-value" } });
    const result = await fixture.observer.scan({ ...fixture.input, includePodMetrics: true, healthService: { namespace: "app", name: "web" } });
    assert.equal(result.observation.status, "DRIFT");
    assert.equal(result.observation.health?.status, "UP");
    assert.equal(result.observation.workloadMetrics?.podCount, 1);
    assert.equal(result.observation.workloadMetrics?.restartCount, 2);
    const configFinding = result.findings.find((finding) => finding.kind === "ConfigMap");
    assert.equal(configFinding?.desiredRedacted, "[REDACTED]");
    assert.equal(configFinding?.liveRedacted, "[REDACTED]");
    for (const file of ["observations.jsonl", "findings.jsonl", "application-health.jsonl", "workload-metrics.jsonl", "events.jsonl"]) {
      const contents = await readFile(join(fixture.stateDir, file), "utf8");
      assert.doesNotMatch(contents, /config-canary-value|live-canary-value/);
    }
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("watch expiration records a gap, performs a full relist, and stops cleanly", async () => {
  const fixture = await setup();
  const controller = new AbortController();
  try {
    assert.equal(fixture.store.beginWatch(fixture.input.runId, "2026-01-01T00:00:00Z"), false);
    const watchTask = fixture.observer.watch(fixture.input, controller.signal, { retryDelayMs: 1 });
    const deadline = Date.now() + 3_000;
    while (fixture.store.observations("run-test").length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 5));
    controller.abort();
    await watchTask;
    assert.equal(fixture.store.observations("run-test").length, 2);
    assert.ok(fixture.kube.watches >= RESOURCE_KINDS.length);
    const events = await readFile(join(fixture.stateDir, "events.jsonl"), "utf8");
    assert.match(events, /resource-version-expired/);
    assert.match(events, /process-interrupted/);
    assert.match(events, /full-reconcile/);
    assert.equal(fixture.store.beginWatch(fixture.input.runId, "2026-01-01T00:05:00Z"), false);
  } finally { controller.abort(); fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("hash-chain verification detects evidence edits", async () => {
  const fixture = await setup();
  try {
    const scan = await fixture.observer.scan(fixture.input);
    const path = join(fixture.stateDir, "observations.jsonl");
    const content = await readFile(path, "utf8");
    await writeFile(path, content.replace(/run-test/, "edited-run"));
    const chains = await fixture.evidence.verify();
    assert.equal(chains.observations?.valid, false);
    await assert.rejects(fixture.evidence.appendScan(scan.observation, scan.findings), /integrity failure/);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

