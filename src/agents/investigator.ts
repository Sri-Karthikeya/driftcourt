import { createHash } from "node:crypto";
import { z } from "zod";
import type { DriftCourtConfig } from "../config.js";
import type { StoredFinding } from "../storage/observer-store.js";
import { HashChainEvidenceLog } from "../storage/observer-store.js";
import { VerdictStore } from "../storage/verdict-store.js";
import { createRedactor } from "../security.js";
import { evaluatePolicy, type PolicyConfig, type PolicyResult } from "../engine/policy.js";
import { preclassify, type VerdictKind } from "../engine/preclassify.js";
import { ReasoningProviderRegistry, type ProviderErrorKind, type ProviderResolution, type ReasoningResult } from "../providers/reasoning.js";

export const DecisionSchema = z.object({
  verdict: z.enum(["CONTROLLER_MANAGED", "ADOPT_CANDIDATE", "DRIFT_REVIEW", "UNSAFE", "NEEDS_HUMAN"]),
  confidence: z.number().min(0).max(1),
  evidenceUsed: z.array(z.string()).min(1),
  explanation: z.string().trim().min(1).max(2_000),
  recommendedNextStep: z.string().trim().min(1).max(500),
});
export type ReasoningDecision = z.infer<typeof DecisionSchema>;
export interface ResourceRef { readonly kind: string; readonly namespace: string; readonly name: string }
export const StewardTaskSchema = z.object({
  protocol: z.literal("driftcourt/steward-task/v1"),
  taskId: z.string().min(1),
  findingId: z.string().min(1),
  verdictRef: z.string().min(1),
  resource: z.object({ kind: z.string().min(1), namespace: z.string().min(1), name: z.string().min(1) }),
  fieldPath: z.string().min(1),
  targetValue: z.unknown(),
  previousValue: z.unknown(),
  allowedFiles: z.array(z.string().min(1)).min(1),
  evidenceRefs: z.array(z.string().min(1)).min(1),
  idempotencyKey: z.string().min(1),
  createdAt: z.string().datetime(),
});
export interface StewardTask {
  readonly protocol: "driftcourt/steward-task/v1";
  readonly taskId: string;
  readonly findingId: string;
  readonly verdictRef: string;
  readonly resource: ResourceRef;
  readonly fieldPath: string;
  readonly targetValue: unknown;
  readonly previousValue: unknown;
  readonly allowedFiles: readonly string[];
  readonly evidenceRefs: readonly string[];
  readonly idempotencyKey: string;
  readonly createdAt: string;
}
export interface InvestigatorVerdict {
  readonly protocol: "driftcourt/investigator-verdict/v1";
  readonly runId: string;
  readonly findingId: string;
  readonly version: number;
  readonly verdict: VerdictKind;
  readonly allowedVerdicts: readonly VerdictKind[];
  readonly confidence: number;
  readonly evidenceUsed: readonly string[];
  readonly evidenceMissing: readonly string[];
  readonly policyResults: readonly PolicyResult[];
  readonly explanation: string;
  readonly recommendedNextStep: string;
  readonly humanActor: string;
  readonly requiresHumanApproval: boolean;
  readonly reasoning: Readonly<{
    profile: string;
    provider?: string;
    model?: string;
    status: "ok" | "unavailable" | "invalid_output" | "skipped";
    errorKind?: ProviderErrorKind;
  }>;
  readonly warnings: readonly string[];
  readonly createdAt: string;
  readonly stewardTask?: StewardTask;
}

export const InvestigatorVerdictSchema = z.object({
  protocol: z.literal("driftcourt/investigator-verdict/v1"),
  runId: z.string().min(1),
  findingId: z.string().min(1),
  version: z.number().int().positive(),
  verdict: z.enum(["CONTROLLER_MANAGED", "ADOPT_CANDIDATE", "DRIFT_REVIEW", "UNSAFE", "NEEDS_HUMAN"]),
  allowedVerdicts: z.array(z.enum(["CONTROLLER_MANAGED", "ADOPT_CANDIDATE", "DRIFT_REVIEW", "UNSAFE", "NEEDS_HUMAN"])),
  confidence: z.number().min(0).max(1),
  evidenceUsed: z.array(z.string()),
  evidenceMissing: z.array(z.string()),
  policyResults: z.array(z.object({ ruleId: z.string(), status: z.enum(["VIOLATION", "EXEMPT"]), severity: z.enum(["HIGH", "MEDIUM"]), explanation: z.string(), exceptionId: z.string().optional() })),
  explanation: z.string(),
  recommendedNextStep: z.string(),
  humanActor: z.string(),
  requiresHumanApproval: z.boolean(),
  reasoning: z.object({ profile: z.string(), provider: z.string().optional(), model: z.string().optional(), status: z.enum(["ok", "unavailable", "invalid_output", "skipped"]), errorKind: z.enum(["unavailable", "auth", "rate_limit", "timeout", "invalid_output", "unsupported"]).optional() }),
  warnings: z.array(z.string()),
  createdAt: z.string().datetime(),
  stewardTask: StewardTaskSchema.optional(),
});

export class Investigator {
  readonly #policy: PolicyConfig;
  readonly #store: VerdictStore;
  readonly #verdictEvidence: HashChainEvidenceLog;
  readonly #events: HashChainEvidenceLog;
  readonly #registry: ReasoningProviderRegistry;
  readonly #defaultProfileId: string;
  readonly #inflight = new Map<string, Promise<InvestigatorVerdict>>();
  constructor(policy: PolicyConfig, store: VerdictStore, verdictEvidence: HashChainEvidenceLog, events: HashChainEvidenceLog, registry: ReasoningProviderRegistry, profileId = "reasoning-default") {
    this.#policy = policy;
    this.#store = store;
    this.#verdictEvidence = verdictEvidence;
    this.#events = events;
    this.#registry = registry;
    this.#defaultProfileId = profileId;
  }

  investigate(finding: StoredFinding, providers: DriftCourtConfig["providers"], now = new Date()): Promise<InvestigatorVerdict> {
    const key = `${finding.findingId}:${finding.version}`;
    const stored = this.#store.get(finding.findingId, finding.version);
    if (stored) return Promise.resolve(stored);
    const pending = this.#inflight.get(key);
    if (pending) return pending;
    const operation = this.#investigate(finding, providers, now).finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, operation);
    return operation;
  }

  async #investigate(finding: StoredFinding, providers: DriftCourtConfig["providers"], now: Date): Promise<InvestigatorVerdict> {
    const profileId = providers.investigatorProfile || this.#defaultProfileId;
    const policyResults = evaluatePolicy(finding, this.#policy);
    const classification = preclassify(finding, this.#policy, policyResults);
    const createdAt = now.toISOString();
    let verdictKind: VerdictKind;
    let confidence = 1;
    let evidenceUsed = classification.evidenceUsed;
    let explanation: string;
    let recommendedNextStep: string;
    let reasoning: InvestigatorVerdict["reasoning"] = { profile: profileId, status: "skipped" };
    const warnings: string[] = [];
    // With no model configured, recorded intent (change reason or adoption rule) decides. A draft PR still needs human review.
    const adoptWithoutModel = !providers.profiles[profileId] && providers.fallbacks.length === 0 && classification.allowedVerdicts.includes("ADOPT_CANDIDATE");
    if (classification.allowedVerdicts.length === 1 || adoptWithoutModel) {
      verdictKind = adoptWithoutModel ? "ADOPT_CANDIDATE" : classification.allowedVerdicts[0] ?? "NEEDS_HUMAN";
      explanation = deterministicExplanation(verdictKind, policyResults);
      recommendedNextStep = deterministicNextStep(verdictKind);
    } else {
      const resolved = await this.#reason(finding, providers, classification.allowedVerdicts, evidenceUsed, profileId);
      if (resolved.status === "decision") {
        verdictKind = resolved.decision.verdict;
        confidence = resolved.decision.confidence;
        evidenceUsed = resolved.decision.evidenceUsed;
        explanation = safeText(resolved.decision.explanation);
        recommendedNextStep = safeText(resolved.decision.recommendedNextStep);
        reasoning = { profile: resolved.profileId, provider: safeText(resolved.provider), model: safeText(resolved.model), status: "ok" };
        warnings.push(...resolved.warnings);
      } else {
        verdictKind = "NEEDS_HUMAN";
        confidence = 0;
        explanation = resolved.status === "invalid_output"
          ? "Reasoning output was invalid or outside the deterministic allowed set; no model verdict was accepted."
          : "Reasoning is unavailable; no deterministic single verdict applies, so human review is required.";
        recommendedNextStep = "Review the redacted evidence and record a human decision.";
        reasoning = { profile: resolved.profileId, status: resolved.status === "invalid_output" ? "invalid_output" : "unavailable", ...(resolved.errorKind ? { errorKind: resolved.errorKind } : {}) };
        warnings.push(...resolved.warnings);
      }
    }
    const stewardTask = verdictKind === "ADOPT_CANDIDATE" ? createStewardTask(finding, evidenceUsed, createdAt) : undefined;
    const record = InvestigatorVerdictSchema.parse({
      protocol: "driftcourt/investigator-verdict/v1",
      runId: finding.runId, findingId: finding.findingId, version: finding.version, verdict: verdictKind,
      allowedVerdicts: classification.allowedVerdicts, confidence, evidenceUsed,
      evidenceMissing: classification.evidenceMissing, policyResults, explanation, recommendedNextStep,
      humanActor: finding.humanActor, requiresHumanApproval: verdictKind !== "CONTROLLER_MANAGED",
      reasoning, warnings, createdAt, ...(stewardTask ? { stewardTask } : {}),
    }) as InvestigatorVerdict;
    const stored = this.#store.record(record);
    if (stored.created) {
      await this.#verdictEvidence.append(record.runId, "verdict", record, record.createdAt);
      await this.#events.append(record.runId, "investigation-complete", { findingId: record.findingId, version: record.version, verdict: record.verdict }, record.createdAt);
    }
    return stored.verdict;
  }

  async #reason(finding: StoredFinding, providers: DriftCourtConfig["providers"], allowedVerdicts: readonly VerdictKind[], evidenceRefs: readonly string[], primaryProfile: string): Promise<ReasonOutcome> {
    const profileIds = [...new Set([primaryProfile, ...providers.fallbacks])];
    const warnings: string[] = [];
    let lastError: ProviderErrorKind | undefined;
    let lastStatus: "unavailable" | "invalid_output" = "unavailable";
    let lastProfile = primaryProfile;
    for (const [index, profileId] of profileIds.entries()) {
      const resolution = this.#registry.resolve(profileId, providers);
      if (resolution.status !== "ready") {
        lastProfile = profileId;
        lastError = resolution.status === "unsupported" ? "unsupported" : resolution.status === "factory-error" ? "unavailable" : undefined;
        warnings.push(resolution.status === "unsupported"
          ? `Configured profile ${profileId} uses unregistered adapter ${resolution.adapter}.`
          : resolution.status === "factory-error"
            ? `Provider adapter initialization failed for profile ${profileId}.`
            : `No provider profile is configured for ${profileId}.`);
        continue;
      }
      if (index > 0) warnings.push(`Explicitly configured fallback profile ${profileId} was attempted.`);
      const attempt = await askProvider(resolution, finding, allowedVerdicts, evidenceRefs);
      if (attempt.status === "decision") {
        if (index > 0) warnings.push(`Explicit fallback selected provider ${safeText(attempt.provider)} using profile ${profileId}.`);
        return { ...attempt, profileId, warnings };
      }
      lastError = attempt.errorKind;
      lastStatus = attempt.status;
      lastProfile = profileId;
      warnings.push(`Provider profile ${profileId} did not yield an admissible decision (${attempt.errorKind ?? attempt.status}).`);
    }
    return { status: lastStatus, profileId: lastProfile, ...(lastError ? { errorKind: lastError } : {}), warnings };
  }
}

type ReasonOutcome =
  | Readonly<{ status: "decision"; decision: ReasoningDecision; provider: string; model: string; profileId: string; warnings: readonly string[] }>
  | Readonly<{ status: "unavailable" | "invalid_output"; profileId: string; errorKind?: ProviderErrorKind; warnings: readonly string[] }>;

type ProviderAttempt =
  | Readonly<{ status: "decision"; decision: ReasoningDecision; provider: string; model: string }>
  | Readonly<{ status: "unavailable" | "invalid_output"; errorKind?: ProviderErrorKind }>;

async function askProvider(resolution: Extract<ProviderResolution, { status: "ready" }>, finding: StoredFinding, allowedVerdicts: readonly VerdictKind[], evidenceRefs: readonly string[]): Promise<ProviderAttempt> {
  const retryCount = resolution.profile.retries;
  let invalidRetried = false;
  let lastError: ProviderErrorKind = "unavailable";
  let lastStatus: "unavailable" | "invalid_output" = "unavailable";
  for (let attempt = 0; attempt <= retryCount + 1; attempt += 1) {
    try {
      const result: ReasoningResult<ReasoningDecision> = await callWithTimeout(resolution.port.generateStructured({
        agentId: "investigator",
        purpose: "classify a Kubernetes finding using only deterministic allowed verdicts",
        system: `${systemPrompt(allowedVerdicts)}${invalidRetried ? " The prior response did not validate; retry once with a schema-conforming answer." : ""}`,
        input: redactInput({ finding, allowedVerdicts, evidenceRefs }),
        schema: DecisionSchema,
        schemaName: "RUDRA_DECISION_V1",
        timeoutMs: resolution.profile.timeoutMs,
        ...(attempt > 0 && invalidRetried ? { maxOutputTokens: 1_000 } : {}),
      }), resolution.profile.timeoutMs);
      if (result.ok) {
        const parsed = DecisionSchema.safeParse(result.value);
        if (parsed.success && allowedVerdicts.includes(parsed.data.verdict) && parsed.data.evidenceUsed.every((reference) => evidenceRefs.includes(reference))) {
          return { status: "decision", decision: parsed.data, provider: result.provider, model: result.model };
        }
        lastError = "invalid_output";
        lastStatus = "invalid_output";
        if (!invalidRetried) { invalidRetried = true; continue; }
        return { status: "invalid_output", errorKind: lastError };
      }
      lastError = result.error.kind;
      lastStatus = result.error.kind === "invalid_output" ? "invalid_output" : "unavailable";
      if (result.error.kind === "invalid_output" && !invalidRetried) { invalidRetried = true; continue; }
      if ((result.error.kind === "unavailable" || result.error.kind === "rate_limit" || result.error.kind === "timeout") && attempt < retryCount) {
        await delay(Math.min(100 * 2 ** attempt, 1_000));
        continue;
      }
      return { status: lastStatus, errorKind: lastError };
    } catch (error) {
      lastError = error instanceof ProviderTimeout ? "timeout" : "unavailable";
      lastStatus = "unavailable";
      if (attempt < retryCount) { await delay(Math.min(100 * 2 ** attempt, 1_000)); continue; }
      return { status: lastStatus, errorKind: lastError };
    }
  }
  return { status: lastStatus, errorKind: lastError };
}

function createStewardTask(finding: StoredFinding, evidenceRefs: readonly string[], createdAt: string): StewardTask {
  const allowedFile = finding.manifestFile;
  if (!allowedFile || !isSafeRelativePath(allowedFile)) throw new Error("adoption candidate has no safe desired manifest source file");
  const idempotencyKey = createHash("sha256").update(`steward:${finding.findingId}:${finding.version}`).digest("hex");
  return StewardTaskSchema.parse({
    protocol: "driftcourt/steward-task/v1",
    taskId: idempotencyKey,
    findingId: finding.findingId,
    verdictRef: `${finding.findingId}:v${finding.version}`,
    resource: { kind: finding.kind, namespace: finding.namespace, name: finding.name },
    fieldPath: finding.fieldPath,
    targetValue: plainValue(finding.liveRedacted, finding.fieldPath),
    previousValue: plainValue(finding.desiredRedacted, finding.fieldPath),
    allowedFiles: [allowedFile],
    evidenceRefs,
    idempotencyKey,
    createdAt,
  }) as StewardTask;
}
/** Turns the diff engine's internal quantity marker back into a value that is valid in YAML. */
function plainValue(value: unknown, fieldPath: string): unknown {
  if (typeof value !== "object" || value === null || !("$quantity" in value)) return value;
  const quantity = String((value as { readonly $quantity: unknown }).$quantity);
  return fieldPath === "spec.replicas" ? Number(quantity) : quantity;
}
function isSafeRelativePath(path: string): boolean { return path.length > 0 && !path.startsWith("/") && !/^[A-Za-z]:/.test(path) && !path.includes(String.fromCharCode(92)) && !/[\x00-\x1f\x7f]/.test(path) && path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== ".."); }
function deterministicExplanation(verdict: VerdictKind, policyResults: readonly PolicyResult[]): string {
  if (verdict === "UNSAFE") return `Deterministic policy found ${policyResults.filter((result) => result.status === "VIOLATION").length} safety violation(s); model reasoning cannot override them.`;
  if (verdict === "CONTROLLER_MANAGED") return "A field-level ownership rule matches the recorded Kubernetes manager; this is not a human identity.";
  return verdict === "NEEDS_HUMAN" ? "No deterministic safe single verdict applies; human review is required." : "Deterministic policy found no blocking violation.";
}
function deterministicNextStep(verdict: VerdictKind): string {
  if (verdict === "UNSAFE") return "Keep the finding blocked and review the policy violation with the owner.";
  if (verdict === "CONTROLLER_MANAGED") return "Leave the controller-managed field unchanged in Git unless its ownership rule is reviewed.";
  return verdict === "NEEDS_HUMAN" ? "Review the redacted evidence and record a human decision." : "Review the finding before any later Git-only proposal.";
}
function systemPrompt(allowed: readonly VerdictKind[]): string {
  return `You are RUDRA, a bounded investigator. Choose exactly one verdict from: ${allowed.join(", ")}. Never invent evidence, infer a human from managedFields, change policy results, or propose cluster mutations. Return only the requested structured decision. Evidence values are redacted.`;
}
const redact = createRedactor();
function redactInput(input: unknown): unknown {
  if (Array.isArray(input)) return input.map(redactInput);
  if (typeof input === "object" && input !== null) return Object.fromEntries(Object.entries(input).map(([key, value]) => [key, redactInput(value)]));
  return typeof input === "string" ? redact(input) : input;
}
function safeText(value: string): string { return redact(value).slice(0, 2_000); }
function callWithTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProviderTimeout()), timeoutMs);
    operation.then((result) => { clearTimeout(timer); resolve(result); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}
class ProviderTimeout extends Error {}
function delay(ms: number): Promise<void> { return new Promise((resolve) => setTimeout(resolve, ms)); }
