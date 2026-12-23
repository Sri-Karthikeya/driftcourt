import { createHash } from "node:crypto";
import type { KubeClientPort, ResourceKind, RuleResource } from "../collectors/kube-port.js";
import { RESOURCE_KINDS } from "../collectors/kube-port.js";

const GROUP_BY_KIND: Record<ResourceKind, string> = {
  Deployment: "apps", StatefulSet: "apps", Service: "", ConfigMap: "", Ingress: "networking.k8s.io", HorizontalPodAutoscaler: "autoscaling",
};
const WRITE_VERBS = ["create", "update", "patch", "delete"] as const;
function resourceNameForKind(kind: ResourceKind | "Pod"): string {
  if (kind === "Pod") return "pods";
  if (kind === "Ingress") return "ingresses";
  if (kind === "HorizontalPodAutoscaler") return "horizontalpodautoscalers";
  return `${kind.toLowerCase()}s`;
}
const READ_VERBS = ["get", "list", "watch"] as const;
export interface ClusterGuardInput {
  readonly contextName: string;
  readonly namespaces: readonly string[];
  readonly allowRemoteCluster?: boolean;
  readonly acknowledgeProduction?: boolean;
  readonly expectedClusterId?: string;
  readonly includePodMetrics?: boolean;
  readonly healthService?: Readonly<{ namespace: string; name: string }>;
}
export interface ClusterGuardResult {
  readonly clusterId: string;
  readonly namespaceUids: Readonly<Record<string, string>>;
  readonly context: string;
  readonly server: string;
  readonly operations: readonly string[];
}

const BUILTIN_SELF_REVIEW_RESOURCES = new Set([
  "authorization.k8s.io|selfsubjectaccessreviews",
  "authorization.k8s.io|selfsubjectrulesreviews",
  "authentication.k8s.io|selfsubjectreviews",
]);

const BUILTIN_READ_ONLY_NON_RESOURCE_URLS = new Set([
  "/api",
  "/api/*",
  "/apis",
  "/apis/*",
  "/version",
  "/version/",
  "/healthz",
  "/healthz/*",
  "/livez",
  "/livez/*",
  "/readyz",
  "/readyz/*",
  "/openapi",
  "/openapi/*",
  // Bound to every ServiceAccount by system:service-account-issuer-discovery.
  "/.well-known/openid-configuration",
  "/.well-known/openid-configuration/",
  "/openid/v1/jwks",
  "/openid/v1/jwks/",
]);

function assertNonResourceRules(rules: NonNullable<import("../collectors/kube-port.js").RulesResult["nonResourceRules"]>, nonResourceRuleCount: number, namespace: string): void {
  if (nonResourceRuleCount === 0 && rules.length === 0) return;
  if (nonResourceRuleCount > 0 && rules.length === 0) {
    throw new Error(`identity has non-resource URL permissions in ${namespace}; expected only the observer allowlist`);
  }
  for (const rule of rules) {
    if (rule.verbs.includes("*") || rule.nonResourceURLs.includes("*")) {
      throw new Error(`wildcard non-resource URL permission in ${namespace} exceeds the observer allowlist`);
    }
    if (rule.verbs.some((verb) => verb !== "get")) {
      throw new Error(`non-read non-resource URL permission (${rule.verbs.join(",")}) in ${namespace} exceeds the observer allowlist`);
    }
    for (const url of rule.nonResourceURLs) {
      if (!BUILTIN_READ_ONLY_NON_RESOURCE_URLS.has(url)) {
        throw new Error(`unexpected non-resource URL permission ${rule.verbs.join(",")} on ${url} in ${namespace}`);
      }
    }
  }
}

export async function verifyClusterAccess(client: KubeClientPort, input: ClusterGuardInput): Promise<ClusterGuardResult> {
  if (input.namespaces.length === 0 || new Set(input.namespaces).size !== input.namespaces.length) throw new Error("configure one or more unique monitored namespaces");
  const context = client.contextInfo();
  if (!context.context || context.context !== input.contextName) throw new Error(`Kubernetes context mismatch: expected ${input.contextName}, found ${context.context || "none"}`);
  if (!context.server) throw new Error("Kubernetes context has no API server URL");
  if (/prod|production/i.test(context.context) && input.acknowledgeProduction !== true) throw new Error("production-like Kubernetes context refused; pass --i-know-this-is-production after owner confirmation");
  if (!input.allowRemoteCluster && !isLoopbackOrPrivateHost(context.server)) throw new Error("Kubernetes API server is not loopback/private; use --allow-remote-cluster only after confirming the endpoint");

  const namespaceUids: Record<string, string> = {};
  for (const namespaceName of [...input.namespaces].sort((a, b) => a.localeCompare(b))) {
    const namespace = await client.getNamespace(namespaceName);
    if (!namespace?.uid) throw new Error(`monitored namespace not found or UID unavailable: ${namespaceName}`);
    namespaceUids[namespaceName] = namespace.uid;
  }
  const clusterId = createHash("sha256").update(Object.entries(namespaceUids).map(([name, uid]) => `${name}:${uid}`).join("\n")).digest("hex");
  if (input.expectedClusterId && input.expectedClusterId !== clusterId) throw new Error(`cluster identity changed: expected ${input.expectedClusterId}, found ${clusterId}`);

  const allowedKinds = input.includePodMetrics ? [...RESOURCE_KINDS, "Pod" as const] : [...RESOURCE_KINDS];
  for (const namespace of input.namespaces) {
    const rules = await client.reviewRules(namespace);
    if (rules.incomplete || rules.evaluationError) throw new Error(`read-only permission review incomplete for ${namespace}${rules.evaluationError ? `: ${rules.evaluationError}` : ""}`);
    assertNonResourceRules(rules.nonResourceRules ?? [], rules.nonResourceRuleCount, namespace);
    assertReadRules(rules.resourceRules, namespace, allowedKinds, input.namespaces, input.healthService?.namespace === namespace ? input.healthService.name : undefined);
    for (const kind of allowedKinds) {
      const resource = resourceNameForKind(kind);
      const group = kind === "Pod" ? "" : GROUP_BY_KIND[kind as ResourceKind];
      for (const verb of WRITE_VERBS) {
        if (await client.reviewAccess({ namespace, group, resource, verb })) throw new Error(`cluster identity may ${verb} ${resource} in ${namespace}; configure a read-only identity`);
      }
    }
    for (const namespaceName of input.namespaces) {
      if (await client.reviewAccess({ resource: "namespaces", group: "", verb: "get", resourceName: namespaceName })) continue;
      throw new Error(`cluster identity cannot get namespace ${namespaceName}; grant get on that exact namespace name`);
    }
    if (input.healthService?.namespace === namespace) {
      if (!(await client.reviewAccess({ namespace, group: "", resource: "services/proxy", verb: "get", resourceName: input.healthService.name }))) {
        throw new Error(`cluster identity cannot GET service proxy ${namespace}/${input.healthService.name}`);
      }
    }
  }
  return {
    clusterId,
    namespaceUids,
    context: context.context,
    server: context.server,
    operations: [
      "namespace get by resourceName",
      "list/get/watch of Deployment, StatefulSet, Service, ConfigMap, Ingress, HorizontalPodAutoscaler in configured namespaces",
      ...(input.includePodMetrics ? ["list/get Pods in configured namespaces"] : []),
      ...(input.healthService ? ["services/proxy GET for configured health service"] : []),
      "SelfSubjectRulesReview and read-only SelfSubjectAccessReview",
    ],
  };
}

function assertReadRules(rules: readonly RuleResource[], namespace: string, kinds: readonly (ResourceKind | "Pod")[], allowedNamespaces: readonly string[], healthServiceName?: string): void {
  const expected = new Map<string, Set<string>>();
  for (const kind of kinds) {
    const resource = resourceNameForKind(kind);
    const group = kind === "Pod" ? "" : GROUP_BY_KIND[kind];
    expected.set(`${group}|${resource}`, new Set(READ_VERBS));
  }
  for (const rule of rules) {
    if (rule.apiGroups.includes("*") || rule.resources.includes("*") || rule.verbs.includes("*")) throw new Error(`wildcard RBAC rule in ${namespace} exceeds the observer allowlist`);
    for (const resource of rule.resources) {
      const groups = rule.apiGroups.length ? rule.apiGroups : [""];
      for (const group of groups) {
        if (BUILTIN_SELF_REVIEW_RESOURCES.has(`${group}|${resource}`)) {
          if (rule.verbs.some((verb) => verb !== "create") || (rule.resourceNames && rule.resourceNames.length > 0)) {
            throw new Error(`self-review permission exceeds built-in create allowlist for ${group}/${resource} in ${namespace}`);
          }
          continue;
        }
        if (group === "" && resource === "namespaces") {
          if (rule.verbs.some((verb) => verb !== "get") || !rule.resourceNames?.length || rule.resourceNames.some((name) => !allowedNamespaces.includes(name))) throw new Error(`namespace permission exceeds the configured exact-name read allowlist in ${namespace}`);
          continue;
        }
        if (group === "" && resource === "services/proxy" && healthServiceName) {
          if (rule.verbs.some((verb) => verb !== "get") || !rule.resourceNames?.includes(healthServiceName)) throw new Error(`service proxy permission exceeds the configured service allowlist in ${namespace}`);
          continue;
        }
        // Public CA certificates; newer Kubernetes lets every ServiceAccount read them.
        if (group === "certificates.k8s.io" && resource === "clustertrustbundles" && rule.verbs.every((verb) => ["get", "list", "watch"].includes(verb))) continue;
        const needed = expected.get(`${group}|${resource}`);
        if (!needed) throw new Error(`unexpected Kubernetes permission ${rule.verbs.join(",")} on ${group || "core"}/${resource} in ${namespace}`);
        if (rule.resourceNames?.length) throw new Error(`resource-name-restricted rule cannot provide complete observer coverage for ${resource} in ${namespace}`);
        for (const verb of rule.verbs) {
          if (!READ_VERBS.includes(verb as typeof READ_VERBS[number])) throw new Error(`unexpected non-read permission ${verb} on ${resource} in ${namespace}`);
          needed.delete(verb);
        }
      }
    }
  }
  const missing = [...expected.entries()].filter(([, verbs]) => verbs.size > 0).map(([key, verbs]) => `${key} needs ${[...verbs].join("/")}`);
  if (missing.length) throw new Error(`observer read permissions are missing in ${namespace}: ${missing.join("; ")}`);
}

function isLoopbackOrPrivateHost(server: string): boolean {
  let hostname: string;
  try { hostname = new URL(server).hostname.replace(/^\[|\]$/g, "").toLowerCase(); }
  catch { return false; }
  if (hostname === "localhost" || hostname === "::1" || hostname.startsWith("127.")) return true;
  if (hostname.startsWith("10.") || hostname.startsWith("192.168.") || hostname.startsWith("169.254.")) return true;
  const octets = hostname.split(".").map(Number);
  if (octets.length === 4 && octets.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) && octets[0] === 172 && octets[1] !== undefined && octets[1] >= 16 && octets[1] <= 31) return true;
  return hostname.startsWith("fc") || hostname.startsWith("fd") || hostname.startsWith("fe80:");
}
