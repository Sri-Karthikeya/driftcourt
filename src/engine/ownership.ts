import { readFile } from "node:fs/promises";
import { parse as parseYaml } from "yaml";
import type { KubernetesResource } from "../collectors/kube-port.js";

export interface OwnershipRule {
  readonly id: string;
  readonly kind: string;
  readonly namespace?: string;
  readonly name?: string;
  readonly fieldPath: string;
  readonly expectedManager: string;
}
export interface OwnershipMatch { readonly ruleId: string; readonly expectedManager: string; readonly observedManager?: string; readonly status: "MATCHED" | "MISMATCH" | "PLACEHOLDER" }
export async function loadOwnershipRules(path: string): Promise<readonly OwnershipRule[]> {
  const parsed: unknown = parseYaml(await readFile(path, "utf8"));
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("ownership config must be a YAML mapping");
  const rules = (parsed as Record<string, unknown>).rules;
  if (!Array.isArray(rules)) throw new Error("ownership config rules must be an array");
  return rules.map((rule, index) => {
    if (typeof rule !== "object" || rule === null || Array.isArray(rule)) throw new Error(`ownership rule ${index + 1} must be a mapping`);
    const value = rule as Record<string, unknown>;
    if (typeof value.id !== "string" || typeof value.kind !== "string" || typeof value.fieldPath !== "string" || typeof value.expectedManager !== "string") throw new Error(`ownership rule ${index + 1} is missing required string fields`);
    return { id: value.id, kind: value.kind, fieldPath: value.fieldPath, expectedManager: value.expectedManager,
      ...(typeof value.namespace === "string" ? { namespace: value.namespace } : {}), ...(typeof value.name === "string" ? { name: value.name } : {}) };
  });
}
export function matchOwnership(resource: KubernetesResource, fieldPath: string, rules: readonly OwnershipRule[]): readonly OwnershipMatch[] {
  const matches: OwnershipMatch[] = [];
  for (const rule of rules) {
    if (rule.kind !== resource.kind || rule.fieldPath !== fieldPath || (rule.namespace && rule.namespace !== resource.metadata.namespace) || (rule.name && rule.name !== resource.metadata.name)) continue;
    if (rule.expectedManager === "__REPLACE_ME__" || rule.expectedManager.startsWith("__")) {
      matches.push({ ruleId: rule.id, expectedManager: rule.expectedManager, status: "PLACEHOLDER" });
      continue;
    }
    const observed = resource.metadata.managedFields?.find((entry) => entry.manager === rule.expectedManager);
    matches.push({ ruleId: rule.id, expectedManager: rule.expectedManager, ...(observed?.manager ? { observedManager: observed.manager } : {}), status: observed ? "MATCHED" : "MISMATCH" });
  }
  return matches;
}
export function observedChangeReason(resource: KubernetesResource): string | undefined {
  const value = resource.metadata.annotations?.["driftcourt.io/change-reason"];
  return value?.trim() || undefined;
}
export function observedManagers(resource: KubernetesResource): readonly Readonly<{ manager: string; operation: string; time?: string; subresource?: string }>[] {
  return (resource.metadata.managedFields ?? []).filter((entry) => typeof entry.manager === "string").map((entry) => ({
    manager: entry.manager ?? "UNKNOWN",
    operation: entry.operation ?? "UNKNOWN",
    ...(entry.time ? { time: entry.time } : {}),
    ...(entry.subresource ? { subresource: entry.subresource } : {}),
  }));
}
