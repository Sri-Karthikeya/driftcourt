import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { VerdictStore } from "../src/storage/verdict-store.js";
import { StewardLedger } from "../src/storage/steward-ledger.js";
import { KeshavaWorkflow, type KeshavaCodingAgentPort, type KeshavaDraftPrPort, type KeshavaPublisher, type KeshavaSemanticValidator, type KeshavaSonarGatePort, type KeshavaWorktreePort } from "../src/integrations/keshava.js";
import type { StewardTask } from "../src/agents/investigator.js";
import type { CodingTaskResult } from "../src/integrations/tirion-adapter.js";
import type { KeshavaValidation } from "../src/integrations/keshava.js";
import type { SonarGateResult } from "../src/integrations/sonarqube.js";

const task: StewardTask = {
  protocol: "driftcourt/steward-task/v1", taskId: "a".repeat(64), findingId: "finding-1", verdictRef: "finding-1:v1",
  resource: { kind: "Deployment", namespace: "app", name: "web" }, fieldPath: "spec.replicas", targetValue: 3,
  previousValue: 2, allowedFiles: ["k8s/web.yaml"], evidenceRefs: ["finding:finding-1:v1"], idempotencyKey: "a".repeat(64),
  createdAt: "2026-01-01T00:00:00.000Z",
};
const validation = { schemaPassed: true, policyPassed: true, testsPassed: true, liveComparisonPassed: true, errors: [] };
function result(taskId: string, sessionId: string): CodingTaskResult {
  return { status: "succeeded", exitCode: 0, sessionId, changedFiles: ["k8s/web.yaml"], diffPath: "/private/diff", outputPath: "/private/output", startedAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:00:01.000Z", adapter: "tirion", adapterVersion: "test" };
}
async function fixture(safeToRun = true, authorizePublish = true, semanticResults: readonly KeshavaValidation[] = [validation], gateResults: readonly SonarGateResult[] = [{ status: "PASSED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:00.000Z" }]) {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-keshava-"));
  const verdicts = new VerdictStore(join(root, "verdicts.sqlite"));
  const ledger = new StewardLedger(join(root, "steward.sqlite"));
  verdicts.record({
    protocol: "driftcourt/investigator-verdict/v1", runId: "run-1", findingId: task.findingId, version: 1,
    verdict: "ADOPT_CANDIDATE", allowedVerdicts: ["ADOPT_CANDIDATE"], confidence: 1, evidenceUsed: [...task.evidenceRefs], evidenceMissing: [],
    policyResults: [], explanation: "approved", recommendedNextStep: "preserve", humanActor: "owner", requiresHumanApproval: true,
    reasoning: { profile: "test", status: "ok" }, warnings: [], createdAt: task.createdAt, stewardTask: task,
  });
  const worktreePath = join(root, "worktree");
  await mkdir(join(worktreePath, "k8s"), { recursive: true });
  await writeFile(join(worktreePath, "k8s", "web.yaml"), "apiVersion: v1\nkind: Deployment\n");
  const calls = { create: 0, agent: 0, publish: 0, pr: 0, gate: 0 };
  let semanticIndex = 0;
  let gateIndex = 0;
  const worktrees: KeshavaWorktreePort = {
    async create(taskId, baseRef) { calls.create += 1; return { taskId, branch: `driftcourt/${taskId}`, repository: join(root, "repository"), path: worktreePath, baseCommit: "b".repeat(40) }; },
    async readBaseFile() { return "apiVersion: v1\\nkind: Deployment\\nreplicas: 2\\n"; },
    async changedFiles() { return ["k8s/web.yaml"]; },
    async diff() { return "diff"; },
  };
  const agent: KeshavaCodingAgentPort = {
    async check() { return { available: true, safeToRun, warnings: safeToRun ? [] : ["no host attestation"] }; },
    async run(codingTask) { calls.agent += 1; await writeFile(join(codingTask.workspace, "k8s", "web.yaml"), `apiVersion: v1\nkind: Deployment\nreplicas: ${calls.agent + 2}\n`); return result(codingTask.taskId, codingTask.sessionId); },
  };
  const semanticValidator: KeshavaSemanticValidator = { async validate() { const result = semanticResults[Math.min(semanticIndex, semanticResults.length - 1)] ?? validation; semanticIndex += 1; return result; } };
  const publisher: KeshavaPublisher = { async commitAndPush() { calls.publish += 1; return { status: "pushed", headSha: "c".repeat(40) }; } };
  const draftPr: KeshavaDraftPrPort = { async createOrFindDraft() { calls.pr += 1; return { status: "created_draft", branch: `driftcourt/${task.taskId}`, base: "main", url: "https://github.com/owner/repo/pull/42" }; } };
  const sonarGate: KeshavaSonarGatePort = { async readPullRequestGate() { calls.gate += 1; const result = gateResults[Math.min(gateIndex, gateResults.length - 1)] ?? { status: "NOT_COMPUTED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:00.000Z" }; gateIndex += 1; return result; } };
  const workflow = new KeshavaWorkflow({
    verdicts, ledger, worktrees, agent, semanticValidator, publisher, draftPr, sonarGate, privateRoot: join(root, "private"), worktreeRoot: join(root, "worktrees"), baseRef: "main",
    owner: "owner", repository: "repo", projectKey: "owner/repo", prTitle: "Preserve approved change", rollbackNote: "Revert the task commit.", agentDisplayName: "KESHAVA",
    authorizePublish, authorizeDraftPr: authorizePublish, gateTimeoutMs: 1, gatePollMs: 1, sleep: async () => undefined,
  });
  return { root, verdicts, ledger, workflow, calls };
}

test("KESHAVA requires the persisted exact ADOPT_CANDIDATE task and verified Tirion safety before coding starts", async () => {
  const denied = await fixture(false);
  try {
    const outcome = await denied.workflow.run(task);
    assert.equal(outcome.status, "BLOCKED");
    assert.equal(denied.calls.create, 1);
    assert.equal(denied.calls.agent, 0);
    assert.equal(denied.calls.publish, 0);
    assert.equal(denied.calls.pr, 0);
  } finally { denied.verdicts.close(); denied.ledger.close(); await rm(denied.root, { recursive: true, force: true }); }
  const unapproved = await fixture(true);
  try {
    const outcome = await unapproved.workflow.run({ ...task, fieldPath: "spec.replicas.extra" });
    assert.equal(outcome.status, "BLOCKED");
    assert.equal(unapproved.calls.agent, 0);
  } finally { unapproved.verdicts.close(); unapproved.ledger.close(); await rm(unapproved.root, { recursive: true, force: true }); }
});

test("KESHAVA validates, publishes only through explicit ports, reconciles one draft PR, and requires a passed PR gate", async () => {
  const fixtureValue = await fixture();
  try {
    const outcome = await fixtureValue.workflow.run(task);
    assert.equal(outcome.status, "READY_FOR_REVIEW");
    assert.equal(outcome.prUrl, "https://github.com/owner/repo/pull/42");
    assert.equal(outcome.sonar.status, "PASSED");
    assert.equal(outcome.attempts, 1);
    assert.equal(fixtureValue.calls.agent, 1);
    assert.equal(fixtureValue.calls.publish, 1);
    assert.equal(fixtureValue.calls.pr, 1);
    assert.equal(fixtureValue.calls.gate, 1);
    assert.match(await readFile(join(fixtureValue.root, "private", `${task.taskId}.a1.md`), "utf8"), /Allowed files only: k8s\/web.yaml/);
    const repeated = await fixtureValue.workflow.run(task);
    assert.deepEqual(repeated, outcome);
    assert.equal(fixtureValue.calls.agent, 1);
  } finally { fixtureValue.verdicts.close(); fixtureValue.ledger.close(); await rm(fixtureValue.root, { recursive: true, force: true }); }
});

test("KESHAVA stays blocked when publication is not authorized and does not call remote write ports", async () => {
  const fixtureValue = await fixture(true, false);
  try {
    const outcome = await fixtureValue.workflow.run(task);
    assert.equal(outcome.status, "BLOCKED");
    assert.equal(fixtureValue.calls.publish, 0);
    assert.equal(fixtureValue.calls.pr, 0);
    assert.equal(fixtureValue.calls.gate, 0);
  } finally { fixtureValue.verdicts.close(); fixtureValue.ledger.close(); await rm(fixtureValue.root, { recursive: true, force: true }); }
});

test("KESHAVA feeds actual validation failures into a bounded repair attempt", async () => {
  const failed = { ...validation, policyPassed: false, errors: ["policy re-check found a violation"] };
  const fixtureValue = await fixture(true, true, [failed, validation]);
  try {
    const outcome = await fixtureValue.workflow.run(task);
    assert.equal(outcome.status, "READY_FOR_REVIEW");
    assert.equal(outcome.attempts, 2);
    assert.equal(fixtureValue.calls.agent, 2);
    assert.match(await readFile(join(fixtureValue.root, "private", `${task.taskId}.a2.md`), "utf8"), /policy re-check found a violation/);
  } finally { fixtureValue.verdicts.close(); fixtureValue.ledger.close(); await rm(fixtureValue.root, { recursive: true, force: true }); }
});

test("KESHAVA safely blocks an interrupted durable intent before repeating the coding task", async () => {
  const fixtureValue = await fixture();
  try {
    fixtureValue.ledger.begin({
      taskId: task.taskId, idempotencyKey: task.idempotencyKey,
      requestHash: createHash("sha256").update(JSON.stringify(task)).digest("hex"),
      sessionId: `driftcourt-${task.taskId.slice(0, 48)}`, promptHash: "prompt-hash",
      worktreePath: join(fixtureValue.root, "worktrees", task.taskId), updatedAt: new Date().toISOString(),
    });
    const outcome = await fixtureValue.workflow.run(task);
    assert.equal(outcome.status, "NEEDS_HUMAN");
    assert.match(outcome.reason ?? "", /interrupted KESHAVA task/);
    assert.equal(fixtureValue.calls.create, 0);
    assert.equal(fixtureValue.calls.agent, 0);
  } finally { fixtureValue.verdicts.close(); fixtureValue.ledger.close(); await rm(fixtureValue.root, { recursive: true, force: true }); }
});

test("KESHAVA repairs from the actual Sonar failure and does not turn an uncomputed result into ready", async () => {
  const failedGate: SonarGateResult = { status: "FAILED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:00.000Z", reason: "Quality Gate failed" };
  const afterRepair = await fixture(true, true, [validation], [failedGate, { status: "PASSED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:02.000Z" }]);
  try {
    const outcome = await afterRepair.workflow.run(task);
    assert.equal(outcome.status, "READY_FOR_REVIEW");
    assert.equal(outcome.attempts, 2);
    assert.equal(afterRepair.calls.agent, 2);
    assert.match(await readFile(join(afterRepair.root, "private", `${task.taskId}.a2.md`), "utf8"), /Quality Gate failed/);
  } finally { afterRepair.verdicts.close(); afterRepair.ledger.close(); await rm(afterRepair.root, { recursive: true, force: true }); }
  const uncomputed: SonarGateResult = { status: "NOT_COMPUTED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:00.000Z", reason: "check unavailable" };
  const notComputed = await fixture(true, true, [validation], [uncomputed]);
  try {
    const outcome = await notComputed.workflow.run(task);
    assert.equal(outcome.status, "DRAFT_PENDING");
    assert.equal(outcome.prUrl, "https://github.com/owner/repo/pull/42");
    assert.equal(outcome.sonar.status, "NOT_COMPUTED");
    assert.equal(notComputed.calls.agent, 1);
  } finally { notComputed.verdicts.close(); notComputed.ledger.close(); await rm(notComputed.root, { recursive: true, force: true }); }
});

test("KESHAVA caps repair attempts at two and never clears a failed Sonar gate", async () => {
  const uncomputed: SonarGateResult = { status: "NOT_COMPUTED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:00.000Z", reason: "check unavailable" };
  const failedGate: SonarGateResult = { status: "FAILED", projectKey: "owner/repo", pullRequest: "42", checkedAt: "2026-01-01T00:00:00.000Z", reason: "Quality Gate failed" };
  const notComputed = await fixture(true, true, [validation], [uncomputed]);
  try {
    const outcome = await notComputed.workflow.run(task);
    assert.equal(outcome.status, "DRAFT_PENDING");
    assert.equal(outcome.sonar.status, "NOT_COMPUTED");
    assert.equal(notComputed.calls.agent, 1);
  } finally { notComputed.verdicts.close(); notComputed.ledger.close(); await rm(notComputed.root, { recursive: true, force: true }); }
  const repeatedFailure = await fixture(true, true, [validation], [failedGate]);
  try {
    const outcome = await repeatedFailure.workflow.run(task);
    assert.equal(outcome.status, "NEEDS_HUMAN");
    assert.equal(outcome.attempts, 3);
    assert.equal(repeatedFailure.calls.agent, 3);
    assert.equal(repeatedFailure.calls.publish, 3);
  } finally { repeatedFailure.verdicts.close(); repeatedFailure.ledger.close(); await rm(repeatedFailure.root, { recursive: true, force: true }); }
});
