import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { ZodType } from "zod";
import { DEFAULT_CONFIG, loadConfig, setInvestigatorProfile, type DriftCourtConfig } from "../src/config.js";
import { Investigator, type InvestigatorVerdict, type ReasoningDecision } from "../src/agents/investigator.js";
import { DEFAULT_POLICY, evaluatePolicy, loadPolicy } from "../src/engine/policy.js";
import { preclassify } from "../src/engine/preclassify.js";
import { ReasoningProviderRegistry, type ProviderCapabilities, type ProviderErrorKind, type ProviderStatus, type ReasoningPort, type ReasoningRequest, type ReasoningResult } from "../src/providers/reasoning.js";
import type { StoredFinding } from "../src/storage/observer-store.js";
import { HashChainEvidenceLog } from "../src/storage/observer-store.js";
import { VerdictStore } from "../src/storage/verdict-store.js";

type ScriptItem =
  | Readonly<{ kind: "value"; value: unknown }>
  | Readonly<{ kind: "error"; error: ProviderErrorKind }>
  | Readonly<{ kind: "hang" }>;
class ScriptedPort implements ReasoningPort {
  readonly id: string;
  readonly calls: unknown[] = [];
  readonly #items: ScriptItem[];
  readonly #provider: string;
  constructor(id: string, provider: string, items: readonly ScriptItem[]) { this.id = id; this.#provider = provider; this.#items = [...items]; }
  async capabilities(): Promise<ProviderCapabilities> { return { structuredOutput: "json-mode", toolCalling: false, streaming: false, local: true, maxContext: 8_192 }; }
  async check(): Promise<ProviderStatus> { return { ok: true, provider: this.#provider, model: "scripted-model" }; }
  async generateStructured<T>(request: ReasoningRequest<T>): Promise<ReasoningResult<T>> {
    this.calls.push(request);
    const item = this.#items.shift() ?? { kind: "error", error: "unavailable" };
    if (item.kind === "hang") return new Promise<ReasoningResult<T>>(() => undefined);
    if (item.kind === "error") return { ok: false, error: { kind: item.error, message: `scripted ${item.error}` }, provider: this.#provider, latencyMs: 1 };
    const parsed = request.schema.safeParse(item.value);
    if (!parsed.success) return { ok: false, error: { kind: "invalid_output", message: "scripted invalid schema" }, provider: this.#provider, latencyMs: 1 };
    return { ok: true, value: parsed.data, provider: this.#provider, model: "scripted-model", latencyMs: 1 };
  }
}
function finding(overrides: Partial<StoredFinding> = {}): StoredFinding {
  return {
    identityKey: "cluster|Deployment|app|web|spec.replicas", findingId: "finding-1", runId: "run-1", observedAt: "2026-01-01T00:00:00.000Z",
    clusterId: "cluster-1", kind: "Deployment", namespace: "app", name: "web", fieldPath: "spec.replicas", changeClass: "FIELD",
    manifestFile: "k8s/web.yaml", desiredHash: "desired-hash", liveHash: "live-hash", desiredRedacted: 2, liveRedacted: 3,
    managedFields: [], changeReason: "approved rollout", ownershipMatches: [], humanActor: "UNKNOWN",
    git: { commitSha: "commit-1", recentCommits: [{ sha: "commit-1", subject: "base commit" }] },
    health: { status: "UNKNOWN" }, policyResults: [], version: 1, occurrences: 1, firstSeenAt: "2026-01-01T00:00:00.000Z", lastSeenAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}
function providerConfig(adapter: string, route?: string, retries = 0, timeoutMs = 100): DriftCourtConfig["providers"] {
  return {
    profiles: { "reasoning-default": { adapter, ...(route ? { route } : {}), timeoutMs, retries } },
    fallbacks: [],
    investigatorProfile: "reasoning-default",
  };
}
async function setup(policy = DEFAULT_POLICY) {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-investigator-"));
  const store = new VerdictStore(join(root, "verdicts.sqlite"));
  const evidence = new HashChainEvidenceLog(join(root, "verdicts.jsonl"), "investigator");
  const events = new HashChainEvidenceLog(join(root, "events.jsonl"), "investigator");
  const registry = new ReasoningProviderRegistry();
  const investigator = new Investigator(policy, store, evidence, events, registry);
  return { root, store, evidence, events, registry, investigator };
}
function decision(verdict: ReasoningDecision["verdict"], evidenceUsed = ["finding:finding-1:v1"]): ReasoningDecision {
  return { verdict, confidence: 0.72, evidenceUsed, explanation: "The cited evidence supports this bounded classification.", recommendedNextStep: "Review the cited evidence." };
}

test("providers set persists a profile reference without storing credentials or rewriting agent identity", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-profile-"));
  const home = join(root, "home");
  try {
    const path = await setInvestigatorProfile("reasoning-team", join(home, ".driftcourt"));
    assert.match(await (await import("node:fs/promises")).readFile(path, "utf8"), /investigatorProfile: reasoning-team/);
    const loaded = await loadConfig({ home, cwd: root });
    assert.equal(loaded.providers.investigatorProfile, "reasoning-team");
    assert.deepEqual(loaded.agents, DEFAULT_CONFIG.agents);
    await assert.rejects(setInvestigatorProfile("bad/profile", join(home, ".driftcourt")), /profile id/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("default policy loads; deterministic violations produce only UNSAFE and never call reasoning", async () => {
  const policy = await loadPolicy(join(process.cwd(), "config/default-policy.yaml"));
  assert.deepEqual(policy, DEFAULT_POLICY);
  const unsafe = finding({ fieldPath: "spec.template.spec.containers[0].securityContext.privileged", desiredRedacted: false, liveRedacted: true, changeReason: "" });
  const results = evaluatePolicy(unsafe, policy);
  assert.deepEqual(results.map((result) => result.ruleId), ["disallowPrivileged"]);
  const classification = preclassify(unsafe, policy, results);
  assert.deepEqual(classification.allowedVerdicts, ["UNSAFE"]);
  const fixture = await setup(policy);
  try {
    const port = new ScriptedPort("primary", "provider-a", [{ kind: "value", value: decision("DRIFT_REVIEW") }]);
    fixture.registry.register("scripted", () => port);
    const verdict = await fixture.investigator.investigate(unsafe, providerConfig("scripted"));
    assert.equal(verdict.verdict, "UNSAFE");
    assert.deepEqual(verdict.allowedVerdicts, ["UNSAFE"]);
    assert.equal(verdict.humanActor, "UNKNOWN");
    assert.equal(verdict.reasoning.status, "skipped");
    assert.equal(port.calls.length, 0);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("default safety policy covers host, privilege, capability, exposure, image, secret, limits, and probe hazards", () => {
  const cases: readonly Readonly<{ finding: StoredFinding; ruleId: string }>[] = [
    { finding: finding({ fieldPath: "spec.template.spec.securityContext.runAsNonRoot", desiredRedacted: true, liveRedacted: false }), ruleId: "requireRunAsNonRoot" },
    { finding: finding({ fieldPath: "spec.template.spec.volumes[0].hostPath.path", desiredRedacted: "[MISSING]", liveRedacted: "/host" }), ruleId: "disallowHostPath" },
    { finding: finding({ fieldPath: "spec.template.spec.hostNetwork", desiredRedacted: false, liveRedacted: true }), ruleId: "disallowHostNetwork" },
    { finding: finding({ fieldPath: "spec.template.spec.hostPID", desiredRedacted: false, liveRedacted: true }), ruleId: "disallowHostPID" },
    { finding: finding({ fieldPath: "spec.template.spec.containers[0].securityContext.capabilities.add[0]", desiredRedacted: "[MISSING]", liveRedacted: ["SYS_ADMIN"] }), ruleId: "allowedCapabilities" },
    { finding: finding({ kind: "Service", fieldPath: "spec.type", desiredRedacted: "ClusterIP", liveRedacted: "NodePort" }), ruleId: "disallowNodePort" },
    { finding: finding({ kind: "Service", fieldPath: "spec.type", desiredRedacted: "ClusterIP", liveRedacted: "LoadBalancer" }), ruleId: "disallowLoadBalancer" },
    { finding: finding({ fieldPath: "data.config", desiredRedacted: "[REDACTED]", liveRedacted: "[REDACTED]", policyHints: { secretLikeValue: true } }), ruleId: "blockSecretLikeValues" },
    { finding: finding({ fieldPath: "spec.template.spec.containers[0].image", desiredRedacted: "example/web:v1", liveRedacted: "example/web:latest" }), ruleId: "requireImageTag" },
    { finding: finding({ fieldPath: "spec.template.spec.containers[0].resources.limits.cpu", desiredRedacted: "500m", liveRedacted: "[MISSING]" }), ruleId: "requireResourceLimits" },
    { finding: finding({ fieldPath: "spec.template.spec.containers[0].readinessProbe.httpGet.path", desiredRedacted: "/ready", liveRedacted: "[MISSING]" }), ruleId: "requireReadinessOrLivenessProbe" },
  ];
  for (const entry of cases) assert.equal(evaluatePolicy(entry.finding, DEFAULT_POLICY)[0]?.ruleId, entry.ruleId, entry.ruleId);
});

test("matched field ownership is deterministic; unknown provenance never enables adoption", async () => {
  const fixture = await setup();
  try {
    const owned = finding({ ownershipMatches: [{ ruleId: "hpa-replicas", expectedManager: "hpa", observedManager: "hpa", status: "MATCHED" }] });
    const controller = await fixture.investigator.investigate(owned, DEFAULT_CONFIG.providers);
    assert.equal(controller.verdict, "CONTROLLER_MANAGED");
    assert.equal(controller.reasoning.status, "skipped");
    const unknown = finding({ findingId: "finding-unknown", changeReason: "", managedFields: [], manifestFile: "k8s/web.yaml" });
    const classified = preclassify(unknown, DEFAULT_POLICY, []);
    assert.deepEqual(classified.allowedVerdicts, ["DRIFT_REVIEW", "NEEDS_HUMAN"]);
    assert.ok(classified.evidenceMissing.includes("verified provenance"));
    assert.ok(classified.evidenceMissing.includes("change-reason annotation or matching adoption rule"));
    const result = await fixture.investigator.investigate(unknown, DEFAULT_CONFIG.providers);
    assert.equal(result.verdict, "NEEDS_HUMAN");
    assert.equal(result.reasoning.status, "unavailable");
    assert.equal(result.humanActor, "UNKNOWN");
    assert.equal(result.allowedVerdicts.includes("ADOPT_CANDIDATE"), false);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("adoption requires explicit intent and one manifest path; task handoff is typed and idempotent", async () => {
  const fixture = await setup();
  try {
    const port = new ScriptedPort("reasoning-default", "provider-a", [{ kind: "value", value: decision("ADOPT_CANDIDATE") }]);
    fixture.registry.register("scripted", () => port);
    const evidence = finding({ changeReason: "approved hotfix" });
    const verdict = await fixture.investigator.investigate(evidence, providerConfig("scripted"), new Date("2026-02-01T00:00:00Z"));
    assert.equal(verdict.verdict, "ADOPT_CANDIDATE");
    assert.equal(verdict.reasoning.status, "ok");
    assert.equal(verdict.stewardTask?.allowedFiles[0], "k8s/web.yaml");
    assert.equal(verdict.stewardTask?.targetValue, 3);
    assert.equal(verdict.stewardTask?.previousValue, 2);
    assert.equal(verdict.stewardTask?.verdictRef, "finding-1:v1");
    assert.equal(verdict.stewardTask?.taskId, verdict.stewardTask?.idempotencyKey);
    const duplicate = await fixture.investigator.investigate(evidence, providerConfig("scripted"), new Date("2026-02-02T00:00:00Z"));
    assert.deepEqual(duplicate, verdict);
    assert.equal(port.calls.length, 1);
    assert.equal(fixture.store.all().length, 1);
    assert.equal((await fixture.evidence.verify()).valid, true);
    assert.equal((await fixture.events.verify()).valid, true);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("invalid or out-of-set provider output is retried once, then fails closed to NEEDS_HUMAN", async () => {
  const fixture = await setup();
  try {
    const port = new ScriptedPort("reasoning-default", "provider-a", [
      { kind: "value", value: decision("UNSAFE") },
      { kind: "value", value: decision("UNSAFE") },
    ]);
    fixture.registry.register("scripted", () => port);
    const result = await fixture.investigator.investigate(finding(), providerConfig("scripted"));
    assert.equal(result.verdict, "NEEDS_HUMAN");
    assert.equal(result.reasoning.status, "invalid_output");
    assert.equal(result.reasoning.errorKind, "invalid_output");
    assert.equal(port.calls.length, 2);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("provider failures are bounded; explicit fallbacks are visible and never silent", async () => {
  const fixture = await setup();
  try {
    const primary = new ScriptedPort("primary-profile", "provider-primary", [{ kind: "error", error: "unavailable" }, { kind: "error", error: "unavailable" }]);
    const backup = new ScriptedPort("backup-profile", "provider-backup", [{ kind: "value", value: decision("DRIFT_REVIEW") }]);
    fixture.registry.register("primary", () => primary);
    fixture.registry.register("backup", () => backup);
    const providers: DriftCourtConfig["providers"] = {
      profiles: {
        "reasoning-default": { adapter: "primary", timeoutMs: 100, retries: 1 },
        "reasoning-backup": { adapter: "backup", timeoutMs: 100, retries: 0 },
      },
      fallbacks: ["reasoning-backup"],
      investigatorProfile: "reasoning-default",
    };
    const result = await fixture.investigator.investigate(finding(), providers);
    assert.equal(primary.calls.length, 2);
    assert.equal(backup.calls.length, 1);
    assert.equal(result.reasoning.profile, "reasoning-backup");
    assert.equal(result.reasoning.provider, "provider-backup");
    assert.ok(result.warnings.some((warning) => warning.includes("Explicit fallback selected")));
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("a hung reasoning call times out within its profile bound and returns typed NEEDS_HUMAN", async () => {
  const fixture = await setup();
  try {
    const port = new ScriptedPort("reasoning-default", "provider-a", [{ kind: "hang" }]);
    fixture.registry.register("scripted", () => port);
    const start = Date.now();
    const result = await fixture.investigator.investigate(finding(), providerConfig("scripted", undefined, 0, 10));
    assert.equal(result.verdict, "NEEDS_HUMAN");
    assert.equal(result.reasoning.status, "unavailable");
    assert.equal(result.reasoning.errorKind, "timeout");
    assert.ok(Date.now() - start < 500);
    assert.equal(port.calls.length, 1);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("provider switching uses the same investigator code and validates adapter capabilities and typed errors", async () => {
  const fixture = await setup();
  try {
    const first = new ScriptedPort("first", "provider-one", [{ kind: "value", value: decision("DRIFT_REVIEW") }]);
    const second = new ScriptedPort("second", "provider-two", [{ kind: "value", value: decision("NEEDS_HUMAN", ["finding:finding-2:v1"]) }]);
    fixture.registry.register("router", (_profileId, profile) => profile.route === "second" ? second : first);
    const firstResult = await fixture.investigator.investigate(finding(), providerConfig("router", "first"));
    const secondResult = await fixture.investigator.investigate(finding({ findingId: "finding-2" }), providerConfig("router", "second"));
    assert.equal(firstResult.reasoning.provider, "provider-one");
    assert.equal(secondResult.reasoning.provider, "provider-two");
    assert.equal(firstResult.verdict, "DRIFT_REVIEW");
    assert.equal(secondResult.verdict, "NEEDS_HUMAN");
    const capabilities = await first.capabilities();
    assert.equal(capabilities.structuredOutput, "json-mode");
    assert.equal((await first.check()).ok, true);
    assert.equal(first.calls.length, 1);
    assert.equal(second.calls.length, 1);
  } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
});

test("policy exceptions require exact scope, reason, and owner; model prompts redact secret-shaped values", async () => {
  const exceptionPolicy = {
    ...DEFAULT_POLICY,
    exceptions: [{ id: "owner-approved", ruleId: "disallowPrivileged", scope: "Deployment/app/web/spec.template.spec.containers[0].securityContext.privileged", reason: "isolated build runner", owner: "platform-team" }],
  };
  const unsafe = finding({ fieldPath: "spec.template.spec.containers[0].securityContext.privileged", desiredRedacted: false, liveRedacted: true });
  assert.equal(evaluatePolicy(unsafe, exceptionPolicy)[0]?.status, "EXEMPT");
  const pathMismatch = evaluatePolicy({ ...unsafe, name: "other" }, exceptionPolicy);
  assert.equal(pathMismatch[0]?.status, "VIOLATION");
  const root = await mkdtemp(join(tmpdir(), "driftcourt-policy-"));
  try {
    const path = join(root, "bad-policy.yaml");
    await writeFile(path, "version: 1\nexceptions:\n  - id: missing-owner\n    ruleId: x\n    scope: broad\n    reason: test\n");
    await assert.rejects(loadPolicy(path), /owner/);
    const fixture = await setup();
    try {
      const token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcd";
      const port = new ScriptedPort("reasoning-default", "provider-a", [{ kind: "value", value: { ...decision("DRIFT_REVIEW"), explanation: token } }]);
      fixture.registry.register("scripted", () => port);
      const verdict = await fixture.investigator.investigate(finding({ findingId: "secret-check", liveRedacted: token }), providerConfig("scripted"));
      assert.doesNotMatch(verdict.explanation, /ghp_/);
      assert.doesNotMatch(JSON.stringify(port.calls), /ghp_/);
    } finally { fixture.store.close(); await rm(fixture.root, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

