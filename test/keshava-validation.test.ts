import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DEFAULT_POLICY } from "../src/engine/policy.js";
import { KeshavaManifestValidator, type KeshavaFindingSource, type KeshavaRepositoryTestPort } from "../src/integrations/keshava-validation.js";
import type { StewardTask } from "../src/agents/investigator.js";
import type { StoredFinding } from "../src/storage/observer-store.js";
import type { TaskWorktree } from "../src/integrations/git-worktree.js";
import type { KubernetesResource } from "../src/collectors/kube-port.js";

const task: StewardTask = {
  protocol: "driftcourt/steward-task/v1", taskId: "a".repeat(64), findingId: "finding-1", verdictRef: "finding-1:v1",
  resource: { kind: "Deployment", namespace: "app", name: "web" }, fieldPath: "spec.replicas", targetValue: 3,
  previousValue: 2, allowedFiles: ["k8s/web.yaml"], evidenceRefs: ["finding:finding-1:v1"], idempotencyKey: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};
const baseYaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  namespace: app\nspec:\n  replicas: 2\n";
const changedYaml = baseYaml.replace("replicas: 2", "replicas: 3");
function finding(overrides: Partial<StoredFinding> = {}): StoredFinding {
  return {
    identityKey: "cluster|Deployment|app|web|spec.replicas", findingId: "finding-1", runId: "run-1", observedAt: "2026-01-01T00:00:00.000Z",
    clusterId: "cluster-1", kind: "Deployment", namespace: "app", name: "web", fieldPath: "spec.replicas", changeClass: "FIELD",
    manifestFile: "k8s/web.yaml", desiredHash: "old", liveHash: "new", desiredRedacted: 2, liveRedacted: 3, managedFields: [],
    changeReason: "approved", ownershipMatches: [], humanActor: "UNKNOWN", git: { commitSha: "base", recentCommits: [] },
    health: { status: "UNKNOWN" }, policyResults: [], version: 1, occurrences: 1, firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}
function liveResource(replicas = 3): KubernetesResource {
  return { apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web", namespace: "app" }, spec: { replicas } };
}
async function runValidator(options: Readonly<{ changedText?: string; live?: KubernetesResource; testPort?: KeshavaRepositoryTestPort; packageJson?: string; sourceFinding?: StoredFinding; task?: StewardTask }> = {}) {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-keshava-validation-"));
  const manifestPath = join(root, "k8s", "web.yaml");
  await (await import("node:fs/promises")).mkdir(join(root, "k8s"), { recursive: true });
  await writeFile(manifestPath, options.changedText ?? changedYaml);
  if (options.packageJson) await writeFile(join(root, "package.json"), options.packageJson);
  const worktree: TaskWorktree = { taskId: "a".repeat(64), branch: `driftcourt/${"a".repeat(64)}`, repository: root, path: root, baseCommit: "b".repeat(40) };
  const findings: KeshavaFindingSource = { findings: () => [options.sourceFinding ?? finding()] };
  const validator = new KeshavaManifestValidator({
    findings, policy: DEFAULT_POLICY, baseFiles: { async readBaseFile() { return baseYaml; } },
    kube: { async listResources() { return { items: [options.live ?? liveResource()] }; } },
    ...(options.testPort ? { tests: options.testPort } : {}),
  });
  const result = await validator.validate(options.task ?? task, worktree, ["k8s/web.yaml"], "test diff");
  return { root, result };
}

test("KESHAVA semantic validation proves exact field-only edit, policy, and fresh read-only live match", async () => {
  const testPort: KeshavaRepositoryTestPort = { async run() { return { passed: true, errors: [] }; } };
  const fixture = await runValidator({ packageJson: JSON.stringify({ scripts: { test: "node --test" } }), testPort });
  try {
    assert.deepEqual(fixture.result, { schemaPassed: true, policyPassed: true, testsPassed: true, liveComparisonPassed: true, errors: [] });
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});

test("KESHAVA rejects unrelated manifest edits, stale live comparison, and missing test runner", async () => {
  const unrelated = await runValidator({ changedText: changedYaml.replace("replicas: 3", "replicas: 3\n  strategy:\n    type: Recreate") });
  try {
    assert.equal(unrelated.result.schemaPassed, true);
    assert.equal(unrelated.result.liveComparisonPassed, true);
    assert.equal(unrelated.result.errors.some((error) => error.includes("changes exceed")), true);
  } finally { await rm(unrelated.root, { recursive: true, force: true }); }
  const stale = await runValidator({ live: liveResource(4) });
  try { assert.equal(stale.result.liveComparisonPassed, false); } finally { await rm(stale.root, { recursive: true, force: true }); }
  const noRunner = await runValidator({ packageJson: JSON.stringify({ scripts: { test: "node --test" } }) });
  try {
    assert.equal(noRunner.result.testsPassed, false);
    assert.ok(noRunner.result.errors.some((error) => error.includes("no restricted test runner")));
  } finally { await rm(noRunner.root, { recursive: true, force: true }); }
});

test("KESHAVA policy re-check rejects an unsafe target even if the manifest parses", async () => {
  const unsafeTask: StewardTask = { ...task, fieldPath: "spec.template.spec.containers[0].securityContext.privileged", previousValue: false, targetValue: true };
  const source = finding({ fieldPath: unsafeTask.fieldPath, desiredRedacted: false, liveRedacted: true });
  const yaml = "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  namespace: app\nspec:\n  template:\n    spec:\n      containers:\n        - name: web\n          securityContext:\n            privileged: true\n";
  const fixture = await runValidator({ task: unsafeTask, sourceFinding: source, changedText: yaml, live: { ...liveResource(), spec: { template: { spec: { containers: [{ name: "web", securityContext: { privileged: true } }] } } } } });
  try {
    assert.equal(fixture.result.policyPassed, false);
    assert.ok(fixture.result.errors.some((error) => error.includes("disallowPrivileged")));
  } finally { await rm(fixture.root, { recursive: true, force: true }); }
});
