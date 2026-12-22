import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { StoredFinding } from "../storage/observer-store.js";

const ExceptionSchema = z.object({
  id: z.string().min(1),
  ruleId: z.string().min(1),
  scope: z.string().min(1),
  reason: z.string().trim().min(1),
  owner: z.string().trim().min(1),
});
const AdoptionRuleSchema = z.object({
  id: z.string().min(1),
  kind: z.string().min(1),
  namespace: z.string().min(1),
  name: z.string().min(1),
  fieldPath: z.string().min(1),
  reason: z.string().trim().min(1),
  owner: z.string().trim().min(1),
});
export const PolicyConfigSchema = z.object({
  version: z.literal(1),
  adoptableFieldPaths: z.array(z.string().min(1)),
  rules: z.object({
    disallowPrivileged: z.boolean(),
    requireRunAsNonRoot: z.boolean(),
    disallowHostPath: z.boolean(),
    disallowHostNetwork: z.boolean(),
    disallowHostPID: z.boolean(),
    allowedCapabilities: z.array(z.string()),
    disallowNodePort: z.boolean(),
    disallowLoadBalancer: z.boolean(),
    blockSecretLikeValues: z.boolean(),
    requireImageTag: z.boolean(),
    requireResourceLimits: z.boolean(),
    requireReadinessOrLivenessProbe: z.boolean(),
  }),
  exceptions: z.array(ExceptionSchema),
  adoptionRules: z.array(AdoptionRuleSchema),
});
export type PolicyConfig = z.infer<typeof PolicyConfigSchema>;
export interface PolicyResult {
  readonly ruleId: string;
  readonly status: "VIOLATION" | "EXEMPT";
  readonly severity: "HIGH" | "MEDIUM";
  readonly explanation: string;
  readonly exceptionId?: string;
}

export const DEFAULT_POLICY: PolicyConfig = PolicyConfigSchema.parse({
  version: 1,
  adoptableFieldPaths: [
    "spec.replicas",
    "spec.template.spec.containers[*].image",
    "spec.template.spec.containers[*].resources.requests.*",
    "spec.template.spec.containers[*].resources.limits.*",
  ],
  rules: {
    disallowPrivileged: true,
    requireRunAsNonRoot: true,
    disallowHostPath: true,
    disallowHostNetwork: true,
    disallowHostPID: true,
    allowedCapabilities: [],
    disallowNodePort: true,
    disallowLoadBalancer: true,
    blockSecretLikeValues: true,
    requireImageTag: true,
    requireResourceLimits: true,
    requireReadinessOrLivenessProbe: true,
  },
  exceptions: [],
  adoptionRules: [],
});

export async function loadPolicy(path: string): Promise<PolicyConfig> {
  const parsed: unknown = parseYaml(await readFile(path, "utf8"));
  const result = PolicyConfigSchema.safeParse(parsed);
  if (!result.success) throw new Error(`invalid policy: ${result.error.issues.map((issue) => `${issue.path.join(".") || "policy"}: ${issue.message}`).join("; ")}`);
  return result.data;
}

export function evaluatePolicy(finding: StoredFinding, policy: PolicyConfig): readonly PolicyResult[] {
  const path = finding.fieldPath;
  const desired = finding.desiredRedacted;
  const live = finding.liveRedacted;
  const violations: Array<{ ruleId: string; severity: PolicyResult["severity"]; explanation: string }> = [];
  const add = (ruleId: string, severity: PolicyResult["severity"], explanation: string) => violations.push({ ruleId, severity, explanation });
  if (policy.rules.disallowPrivileged && endsWithPath(path, "privileged") && live === true) add("disallowPrivileged", "HIGH", "privileged container execution is not allowed by the configured default policy");
  if (policy.rules.requireRunAsNonRoot && endsWithPath(path, "runAsNonRoot") && live !== true) add("requireRunAsNonRoot", "HIGH", "runAsNonRoot must be explicitly true");
  if (policy.rules.disallowHostPath && path.includes("hostPath") && !isMissing(live)) add("disallowHostPath", "HIGH", "hostPath volumes are not allowed by the configured default policy");
  if (policy.rules.disallowHostNetwork && endsWithPath(path, "hostNetwork") && live === true) add("disallowHostNetwork", "HIGH", "hostNetwork is not allowed by the configured default policy");
  if (policy.rules.disallowHostPID && endsWithPath(path, "hostPID") && live === true) add("disallowHostPID", "HIGH", "hostPID is not allowed by the configured default policy");
  if (/\.capabilities\.add(?:\[\d+\])?$/.test(path) && Array.isArray(live)) {
    const extra = live.filter((value) => typeof value === "string" && !policy.rules.allowedCapabilities.includes(value));
    if (extra.length) add("allowedCapabilities", "HIGH", "one or more added Linux capabilities are outside the explicit allowlist");
  }
  if (finding.kind === "Service" && path === "spec.type" && policy.rules.disallowNodePort && live === "NodePort" && desired !== live) add("disallowNodePort", "HIGH", "new NodePort exposure is not allowed by the configured default policy");
  if (finding.kind === "Service" && path === "spec.type" && policy.rules.disallowLoadBalancer && live === "LoadBalancer" && desired !== live) add("disallowLoadBalancer", "HIGH", "new LoadBalancer exposure is not allowed by the configured default policy");
  if (policy.rules.blockSecretLikeValues && (finding.policyHints?.secretLikeValue === true || looksSecretField(path) || containsSecretPattern(live))) add("blockSecretLikeValues", "HIGH", "a secret-looking field or value was detected; its value is not retained or sent to reasoning");
  if (policy.rules.requireImageTag && endsWithPath(path, "image") && typeof live === "string" && hasMutableOrMissingImageTag(live)) add("requireImageTag", "MEDIUM", "container images must use an explicit non-latest tag or digest");
  if (policy.rules.requireResourceLimits && path.includes("resources.limits.") && isMissing(live) && !isMissing(desired)) add("requireResourceLimits", "MEDIUM", "a desired resource limit is absent from live state");
  if (policy.rules.requireReadinessOrLivenessProbe && /\.(?:readinessProbe|livenessProbe)(?:\.|$)/.test(path) && isMissing(live) && !isMissing(desired)) add("requireReadinessOrLivenessProbe", "MEDIUM", "a desired readiness or liveness probe is absent from live state");

  return violations.map((violation) => {
    const exception = policy.exceptions.find((candidate) => candidate.ruleId === violation.ruleId && candidate.scope === `${finding.kind}/${finding.namespace}/${finding.name}/${finding.fieldPath}`);
    return exception
      ? { ...violation, status: "EXEMPT" as const, explanation: `${violation.explanation}; exception ${exception.id}: ${exception.reason} (owner: ${exception.owner})`, exceptionId: exception.id }
      : { ...violation, status: "VIOLATION" as const };
  });
}

export function isAdoptableField(finding: Pick<StoredFinding, "fieldPath">, policy: PolicyConfig): boolean {
  return policy.adoptableFieldPaths.some((pattern) => pathMatches(pattern, finding.fieldPath));
}
export function findAdoptionRule(finding: Pick<StoredFinding, "kind" | "namespace" | "name" | "fieldPath">, policy: PolicyConfig): PolicyConfig["adoptionRules"][number] | undefined {
  return policy.adoptionRules.find((rule) => rule.kind === finding.kind && rule.namespace === finding.namespace && rule.name === finding.name && rule.fieldPath === finding.fieldPath);
}
function pathMatches(pattern: string, path: string): boolean {
  const expression = pattern.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll("\\[\\*\\]", "\\[\\d+\\]").replaceAll("\\*", "[^.]+") ;
  return new RegExp(`^${expression}$`).test(path);
}
function endsWithPath(path: string, key: string): boolean { return path === key || path.endsWith(`.${key}`); }
function isMissing(value: unknown): boolean { return value === undefined || value === null || value === "[MISSING]"; }
function looksSecretField(path: string): boolean { return /(?:password|secret|token|credential|private.?key|authorization)/i.test(path); }
function containsSecretPattern(value: unknown): boolean {
  if (typeof value === "string") return /(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/-]{12,})/.test(value);
  if (Array.isArray(value)) return value.some(containsSecretPattern);
  if (typeof value === "object" && value !== null) return Object.values(value).some(containsSecretPattern);
  return false;
}
function hasMutableOrMissingImageTag(image: string): boolean {
  const finalPart = image.split("/").at(-1) ?? "";
  if (finalPart.includes("@sha256:")) return false;
  const colon = finalPart.lastIndexOf(":");
  return colon < 0 || finalPart.slice(colon + 1).toLowerCase() === "latest";
}
