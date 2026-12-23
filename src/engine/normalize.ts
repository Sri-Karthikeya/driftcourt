import { createHash } from "node:crypto";
import type { KubernetesResource, ResourceKind } from "../collectors/kube-port.js";
import { RESOURCE_KINDS } from "../collectors/kube-port.js";

const SYSTEM_METADATA = new Set(["uid", "resourceVersion", "generation", "creationTimestamp", "managedFields", "selfLink", "ownerReferences"]);
const DEFAULT_ANNOTATIONS = ["kubectl.kubernetes.io/last-applied-configuration", "deployment.kubernetes.io/revision"];
const LIVE_ONLY_PATH_FIELDS = new Set(["env", "envFrom", "args", "command", "volumes", "volumeMounts", "ports"]);
export type ChangeClass = "FIELD" | "MISSING_LIVE" | "UNMANAGED_LIVE";
export interface ResourceDelta {
  readonly kind: ResourceKind;
  readonly namespace: string;
  readonly name: string;
  readonly apiVersion: string;
  readonly fieldPath: string;
  readonly changeClass: ChangeClass;
  readonly desiredHash: string;
  readonly liveHash: string;
  readonly desiredValue: unknown;
  readonly liveValue: unknown;
}

export function normalizeResource(resource: KubernetesResource): Record<string, unknown> {
  return normalize(resource, "") as Record<string, unknown>;
}
export function diffResources(desired: readonly KubernetesResource[], live: readonly KubernetesResource[]): ResourceDelta[] {
  const desiredMap = new Map(desired.map((resource) => [resourceKey(resource), resource]));
  const liveMap = new Map(live.map((resource) => [resourceKey(resource), resource]));
  const autoscaled = new Set(live.filter((resource) => resource.kind === "HorizontalPodAutoscaler").map((resource) => {
    const spec = record(resource.spec);
    const ref = record(spec?.scaleTargetRef);
    return `${String(ref?.kind ?? "")}:${resource.metadata.namespace ?? ""}:${String(ref?.name ?? "")}`;
  }));
  const deltas: ResourceDelta[] = [];
  for (const [key, wanted] of desiredMap) {
    const observed = liveMap.get(key);
    if (!observed) {
      deltas.push(delta(wanted, "$resource", "MISSING_LIVE", wanted, null));
      continue;
    }
    const normalizedDesired = normalizeResource(wanted);
    const normalizedLive = normalizeResource(observed);
    const hpaOwnsReplicas = autoscaled.has(`Deployment:${wanted.metadata.namespace ?? ""}:${wanted.metadata.name}`) || autoscaled.has(`StatefulSet:${wanted.metadata.namespace ?? ""}:${wanted.metadata.name}`);
    compare(normalizedDesired, normalizedLive, "", hpaOwnsReplicas, wanted, deltas);
  }
  for (const [key, extra] of liveMap) {
    if (extra.kind === "ConfigMap" && extra.metadata.name === "kube-root-ca.crt") continue;
    if (desiredMap.has(key)) continue;
    deltas.push(delta(extra, "$resource", "UNMANAGED_LIVE", null, extra));
    // A resource Git does not know about must still be judged for dangerous settings.
    flagRisky(extra, "", "", normalizeResource(extra), deltas);
  }
  return deltas.sort((a, b) => `${a.kind}/${a.namespace}/${a.name}/${a.fieldPath}`.localeCompare(`${b.kind}/${b.namespace}/${b.name}/${b.fieldPath}`));
}

export function hashValue(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}
export function stableResourceKey(resource: Pick<KubernetesResource, "apiVersion" | "kind" | "metadata">): string {
  return `${resource.apiVersion}|${resource.kind}|${resource.metadata.namespace ?? ""}|${resource.metadata.name}`;
}
function resourceKey(resource: KubernetesResource): string { return stableResourceKey(resource); }

function compare(desired: unknown, live: unknown, path: string, hpaOwnsReplicas: boolean, resource: KubernetesResource, out: ResourceDelta[]): void {
  if (semanticEqual(desired, live)) return;
  if (isCanonicalQuantity(desired) && isCanonicalQuantity(live)) {
    out.push(delta(resource, path || "$resource", "FIELD", desired, live));
    return;
  }
  const wantedRecord = record(desired);
  const liveRecord = record(live);
  if (wantedRecord && liveRecord) {
    for (const key of Object.keys(wantedRecord).sort((a, b) => Number(a > b) - Number(a < b))) {
      const nextPath = path ? `${path}.${key}` : key;
      if (!(key in liveRecord)) out.push(delta(resource, nextPath, "FIELD", wantedRecord[key], undefined));
      else compare(wantedRecord[key], liveRecord[key], nextPath, hpaOwnsReplicas, resource, out);
    }
    for (const key of Object.keys(liveRecord).sort((a, b) => Number(a > b) - Number(a < b))) {
      if (key in wantedRecord) continue;
      const nextPath = path ? `${path}.${key}` : key;
      if (shouldFlagLiveOnly(nextPath, key, hpaOwnsReplicas, liveRecord[key])) out.push(delta(resource, nextPath, "FIELD", undefined, liveRecord[key]));
      flagRisky(resource, nextPath, key, liveRecord[key], out);
    }
    return;
  }
  if (Array.isArray(desired) && Array.isArray(live)) {
    const max = Math.max(desired.length, live.length);
    for (let index = 0; index < max; index += 1) {
      const nextPath = `${path}[${index}]`;
      if (index >= desired.length) {
        flagRisky(resource, nextPath, "", live[index], out);
        if (shouldFlagLiveOnly(nextPath, "container", hpaOwnsReplicas, live[index])) out.push(delta(resource, nextPath, "FIELD", undefined, live[index]));
      } else if (index >= live.length) out.push(delta(resource, nextPath, "FIELD", desired[index], undefined));
      else compare(desired[index], live[index], nextPath, hpaOwnsReplicas, resource, out);
    }
    return;
  }
  out.push(delta(resource, path || "$resource", "FIELD", desired, live));
}
/** Reports dangerous settings that exist only in live state, at their exact path, so policy can judge them. */
function flagRisky(resource: KubernetesResource, path: string, key: string, value: unknown, out: ResourceDelta[]): void {
  const risky = ((key === "privileged" || key === "hostNetwork" || key === "hostPID" || key === "hostIPC" || key === "allowPrivilegeEscalation") && value === true)
    || (key === "runAsNonRoot" && value === false)
    || (key === "runAsUser" && value === 0)
    || (key === "hostPath" && value !== undefined && value !== null)
    || (key === "add" && path.endsWith(".capabilities.add") && Array.isArray(value) && value.length > 0);
  if (risky) {
    const seen = out.some((entry) => entry.fieldPath === path && entry.name === resource.metadata.name && entry.kind === resource.kind && entry.namespace === (resource.metadata.namespace ?? ""));
    if (!seen) out.push(delta(resource, path, "FIELD", undefined, value));
    return;
  }
  if (Array.isArray(value)) value.forEach((entry, index) => flagRisky(resource, `${path}[${index}]`, "", entry, out));
  else for (const [childKey, child] of Object.entries(record(value) ?? {})) flagRisky(resource, path ? `${path}.${childKey}` : childKey, childKey, child, out);
}
function shouldFlagLiveOnly(path: string, key: string, hpaOwnsReplicas: boolean, value: unknown): boolean {
  if (path === "metadata.labels" || path === "metadata.annotations") return !DEFAULT_ANNOTATIONS.includes(key) && !key.startsWith("kubectl.kubernetes.io/") && !key.startsWith("deployment.kubernetes.io/");
  if (key === "replicas" && path === "spec" && !hpaOwnsReplicas) return true;
  if (path === "spec.template.spec.serviceAccountName") return value !== "default";
  if (LIVE_ONLY_PATH_FIELDS.has(key) && /(?:^|\.(?:containers|initContainers))(?:\[\d+\])?$/.test(path.slice(0, -key.length - 1))) return true;
  if (key === "containers" && path.endsWith("spec")) return Array.isArray(value) && value.length > 0;
  if (key === "initContainers" && path.endsWith("spec")) return Array.isArray(value) && value.length > 0;
  if (/\.containers\[\d+\]$/.test(path) || /\.initContainers\[\d+\]$/.test(path)) return true;
  return false;
}
function normalize(value: unknown, path: string): unknown {
  if (Array.isArray(value)) return value.map((entry, index) => normalize(entry, `${path}[${index}]`));
  const object = record(value);
  if (!object) return canonicalQuantity(value, path);
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(object).sort(([a], [b]) => a.localeCompare(b))) {
    // Typed Kubernetes client objects can carry unset fields as undefined.
    if (entry === undefined) continue;
    if (path === "" && key === "status") continue;
    if (path === "metadata" && SYSTEM_METADATA.has(key)) continue;
    if (path === "metadata.annotations" && (DEFAULT_ANNOTATIONS.includes(key) || key.startsWith("kubectl.kubernetes.io/") || key.startsWith("deployment.kubernetes.io/"))) continue;
    result[key] = normalize(entry, path ? `${path}.${key}` : key);
  }
  // Server-added annotations are stripped above; do not report the empty map left behind.
  const annotations = record(result.annotations);
  if (path === "metadata" && annotations && Object.keys(annotations).length === 0) delete result.annotations;
  return result;
}
export function canonicalQuantity(value: unknown, path: string): unknown {
  if (typeof value !== "string" && typeof value !== "number") return value;
  if (!(path.includes("resources.requests.") || path.includes("resources.limits.") || path === "spec.replicas")) return value;
  const text = String(value);
  const match = /^(-?\d+(?:\.\d+)?)(m|Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E)?$/.exec(text);
  if (!match) return value;
  const amount = Number(match[1]);
  const suffix = match[2] ?? "";
  const factor: Record<string, number> = { "": 1, m: 0.001, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5, Ei: 1024 ** 6, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18 };
  const normalized = amount * (factor[suffix] ?? 1);
  return Number.isFinite(normalized) ? { $quantity: Number(normalized.toPrecision(14)).toString() } : value;
}
function delta(resource: KubernetesResource, fieldPath: string, changeClass: ChangeClass, desired: unknown, live: unknown): ResourceDelta {
  return {
    kind: resource.kind as ResourceKind,
    namespace: resource.metadata.namespace ?? "",
    name: resource.metadata.name,
    apiVersion: resource.apiVersion,
    fieldPath,
    changeClass,
    desiredHash: hashValue(desired),
    liveHash: hashValue(live),
    desiredValue: desired,
    liveValue: live,
  };
}
function isCanonicalQuantity(value: unknown): value is { readonly $quantity: string } {
  return typeof value === "object" && value !== null && !Array.isArray(value) && typeof (value as Record<string, unknown>).$quantity === "string" && Object.keys(value).length === 1;
}
function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function semanticEqual(left: unknown, right: unknown): boolean { return stableJson(left) === stableJson(right); }
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
}
