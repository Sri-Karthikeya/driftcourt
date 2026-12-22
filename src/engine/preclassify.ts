import type { StoredFinding } from "../storage/observer-store.js";
import { findAdoptionRule, isAdoptableField, type PolicyConfig, type PolicyResult } from "./policy.js";

export const VERDICT_KINDS = ["CONTROLLER_MANAGED", "ADOPT_CANDIDATE", "DRIFT_REVIEW", "UNSAFE", "NEEDS_HUMAN"] as const;
export type VerdictKind = (typeof VERDICT_KINDS)[number];
export interface Preclassification {
  readonly allowedVerdicts: readonly VerdictKind[];
  readonly evidenceUsed: readonly string[];
  readonly evidenceMissing: readonly string[];
  readonly policyResults: readonly PolicyResult[];
  readonly adoptionRuleId?: string;
}

export function preclassify(finding: StoredFinding, policy: PolicyConfig, policyResults: readonly PolicyResult[]): Preclassification {
  if (policyResults.some((result) => result.status === "VIOLATION")) {
    return {
      allowedVerdicts: ["UNSAFE"],
      evidenceUsed: [`finding:${finding.findingId}:v${finding.version}`, ...policyResults.map((result) => `policy:${result.ruleId}`)],
      evidenceMissing: [],
      policyResults,
    };
  }
  const matchedOwnership = finding.ownershipMatches.find((value) => isRecord(value) && value.status === "MATCHED");
  if (matchedOwnership) {
    return { allowedVerdicts: ["CONTROLLER_MANAGED"], evidenceUsed: [`finding:${finding.findingId}:v${finding.version}`, `managed-fields:${finding.kind}/${finding.namespace}/${finding.name}`], evidenceMissing: [], policyResults };
  }
  const provenance: string[] = [];
  if (finding.managedFields.length) provenance.push(`managed-fields:${finding.kind}/${finding.namespace}/${finding.name}`);
  if (finding.changeReason) provenance.push(`change-reason:${finding.findingId}`);
  if (finding.humanActor !== "UNKNOWN") provenance.push(`audit-actor:${finding.humanActor}`);
  const adoptionRule = findAdoptionRule(finding, policy);
  if (adoptionRule) provenance.push(`adoption-rule:${adoptionRule.id}`);
  const hasIntent = Boolean(finding.changeReason || adoptionRule);
  const hasSourceFile = typeof finding.manifestFile === "string" && isSafeSourcePath(finding.manifestFile);
  const adoptable = isAdoptableField(finding, policy) && hasIntent && hasSourceFile;
  const allowedVerdicts: VerdictKind[] = adoptable
    ? ["ADOPT_CANDIDATE", "DRIFT_REVIEW", "NEEDS_HUMAN"]
    : ["DRIFT_REVIEW", "NEEDS_HUMAN"];
  const evidenceUsed = [`finding:${finding.findingId}:v${finding.version}`, ...provenance, ...(finding.git.commitSha ? [`git:${finding.git.commitSha}`] : [])];
  const evidenceMissing = [
    ...(!provenance.length ? ["verified provenance"] : []),
    ...(!hasIntent ? ["change-reason annotation or matching adoption rule"] : []),
    ...(!hasSourceFile ? ["desired manifest source file"] : []),
    ...(!isAdoptableField(finding, policy) ? ["policy-adoptable field class"] : []),
  ];
  return { allowedVerdicts, evidenceUsed, evidenceMissing, policyResults, ...(adoptionRule ? { adoptionRuleId: adoptionRule.id } : {}) };
}
function isSafeSourcePath(path: string): boolean { return path.length > 0 && !path.startsWith("/") && !path.includes("\\") && !path.split("/").includes("..") && !path.split("/").includes(""); }
function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === "object" && value !== null && !Array.isArray(value); }
