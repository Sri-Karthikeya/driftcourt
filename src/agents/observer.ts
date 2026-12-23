import { createHash } from "node:crypto";
import type { KubeClientPort, KubernetesResource, ResourceKind } from "../collectors/kube-port.js";
import { RESOURCE_KINDS } from "../collectors/kube-port.js";
import { readGitSnapshot, type GitReaderInput, type GitSnapshot } from "../collectors/git-reader.js";
import { diffResources, hashValue, stableResourceKey, type ResourceDelta } from "../engine/normalize.js";
import { matchOwnership, observedChangeReason, observedManagers, type OwnershipRule } from "../engine/ownership.js";
import { verifyClusterAccess, type ClusterGuardInput, type ClusterGuardResult } from "../security/cluster-guard.js";
import { createRedactor } from "../security.js";
import { HashChainEvidenceLog, ObservationStore, type FindingCandidate, type ObservationRecord, type StoredFinding } from "../storage/observer-store.js";

export interface ObserverScanInput extends ClusterGuardInput, GitReaderInput {
  readonly runId: string;
  readonly healthPath?: string;
  readonly includePodMetrics?: boolean;
}
export interface ObserverScanResult {
  readonly observation: ObservationRecord;
  readonly findings: readonly StoredFinding[];
  readonly resourceVersions: Readonly<Record<string, string>>;
  readonly cluster?: ClusterGuardResult;
  readonly git?: GitSnapshot;
}
export interface ObserverEvidenceWriter {
  appendScan(observation: ObservationRecord, findings: readonly StoredFinding[]): Promise<void>;
  appendEvent(runId: string, kind: string, data: unknown, ts: string): Promise<void>;
}

export class FileObserverEvidence implements ObserverEvidenceWriter {
  readonly #paths: Readonly<Record<string, HashChainEvidenceLog>>;
  constructor(privateDirectory: string) {
    this.#paths = {
      observations: new HashChainEvidenceLog(`${privateDirectory}/observations.jsonl`),
      findings: new HashChainEvidenceLog(`${privateDirectory}/findings.jsonl`),
      health: new HashChainEvidenceLog(`${privateDirectory}/application-health.jsonl`),
      workload: new HashChainEvidenceLog(`${privateDirectory}/workload-metrics.jsonl`),
      events: new HashChainEvidenceLog(`${privateDirectory}/events.jsonl`),
    };
  }
  async appendScan(observation: ObservationRecord, findings: readonly StoredFinding[]): Promise<void> {
    await this.#append("observations", observation.runId, "observation", { ...observation, findingCount: findings.length }, observation.observedAt);
    await this.#append("events", observation.runId, "observation", { status: observation.status, findingCount: findings.length }, observation.observedAt);
    for (const finding of findings) {
      await this.#append("findings", observation.runId, "finding", finding, observation.observedAt);
      await this.#append("events", observation.runId, "finding", { findingId: finding.findingId, version: finding.version, fieldPath: finding.fieldPath }, observation.observedAt);
    }
    if (observation.health) {
      await this.#append("health", observation.runId, "application-health", observation.health, observation.observedAt);
      await this.#append("events", observation.runId, "application-health", observation.health, observation.observedAt);
    }
    if (observation.workloadMetrics) {
      await this.#append("workload", observation.runId, "workload-metrics", observation.workloadMetrics, observation.observedAt);
      await this.#append("events", observation.runId, "workload-metrics", observation.workloadMetrics, observation.observedAt);
    }
  }
  async appendEvent(runId: string, kind: string, data: unknown, ts: string): Promise<void> { await this.#append("events", runId, kind, data, ts); }
  async verify(): Promise<Readonly<Record<string, Awaited<ReturnType<HashChainEvidenceLog["verify"]>>>>> {
    const result: Record<string, Awaited<ReturnType<HashChainEvidenceLog["verify"]>>> = {};
    for (const [name, log] of Object.entries(this.#paths)) result[name] = await log.verify();
    return result;
  }
  #append(file: string, runId: string, kind: string, data: unknown, ts: string): Promise<unknown> {
    const log = this.#paths[file];
    if (!log) throw new Error(`unknown observer evidence stream: ${file}`);
    return log.append(runId, kind, data, ts);
  }
}

export class Observer {
  readonly #client: KubeClientPort;
  readonly #store: ObservationStore;
  readonly #evidence: ObserverEvidenceWriter;
  readonly #ownership: readonly OwnershipRule[];
  constructor(client: KubeClientPort, store: ObservationStore, evidence: ObserverEvidenceWriter, ownership: readonly OwnershipRule[] = []) {
    this.#client = client;
    this.#store = store;
    this.#evidence = evidence;
    this.#ownership = ownership;
  }

  async scan(input: ObserverScanInput, now = new Date()): Promise<ObserverScanResult> {
    const observedAt = now.toISOString();
    const redact = createRedactor();
    const warnings: string[] = [];
    let snapshot: GitSnapshot | undefined;
    let cluster: ClusterGuardResult | undefined;
    let reason: string | undefined;
    const versions: Record<string, string> = {};
    const live: KubernetesResource[] = [];
    const collectionErrors: string[] = [];
    let pods: readonly KubernetesResource[] = [];
    let health: ObservationRecord["health"] = { status: "UNKNOWN" };
    try {
      snapshot = await readGitSnapshot(input);
      warnings.push(...snapshot.warnings);
      cluster = await verifyClusterAccess(this.#client, input);
      for (const namespace of input.namespaces) {
        for (const kind of RESOURCE_KINDS) {
          const key = `${namespace}/${kind}`;
          try {
            const listed = await this.#client.listResources(kind, namespace);
            versions[key] = listed.resourceVersion ?? "";
            live.push(...listed.items.filter((item) => item.metadata.namespace === namespace));
          } catch (error) { collectionErrors.push(`${key}: ${redact(errorMessage(error))}`); }
        }
      }
      if (input.includePodMetrics) {
        for (const namespace of input.namespaces) {
          try { pods = [...pods, ...await this.#client.listPods(namespace)]; }
          catch (error) { collectionErrors.push(`${namespace}/Pod metrics: ${redact(errorMessage(error))}`); }
        }
      }
      if (input.healthService) {
        const start = Date.now();
        try {
          const body = await withTimeout(this.#client.getServiceProxy(input.healthService.namespace, input.healthService.name, input.healthPath ?? "/"), 5_000);
          health = { status: body.length >= 0 ? "UP" : "DOWN", latencyMs: Date.now() - start };
        } catch (error) { health = { status: "DOWN", latencyMs: Date.now() - start, reason: redact(errorMessage(error)) }; }
      }
    } catch (error) { reason = redact(errorMessage(error)); }

    if (!snapshot || !cluster) {
      const observation: ObservationRecord = { runId: input.runId, observedAt, status: "UNAVAILABLE", resourceCount: 0, ...(snapshot ? { commitSha: snapshot.commitSha } : {}), ...(reason ? { reason } : { reason: "Git or cluster validation did not complete" }), warnings };
      return this.#persist(observation, [], versions);
    }
    warnings.push(...collectionErrors);
    const monitored = new Set(input.namespaces);
    // Compare only what was actually read: a failed list must not look like a missing resource.
    const desired = snapshot.resources.filter((resource) => monitored.has(resource.metadata.namespace ?? "") && versions[`${resource.metadata.namespace}/${resource.kind}`] !== undefined);
    const deltas = diffResources(desired, live);
    const candidates = deltas.map((delta) => toFinding(delta, input.runId, observedAt, cluster as ClusterGuardResult, snapshot as GitSnapshot, desired, live, this.#ownership, health, redact));
    const workloadMetrics = input.includePodMetrics ? summarizeWorkloads(pods, live) : undefined;
    const status = collectionErrors.length ? (live.length ? "PARTIAL" : "UNAVAILABLE") : deltas.length ? "DRIFT" : "CLEAN";
    const observation: ObservationRecord = {
      runId: input.runId, observedAt, status, clusterId: cluster.clusterId, commitSha: snapshot.commitSha,
      resourceCount: live.length, warnings,
      ...(health ? { health } : {}),
      ...(workloadMetrics ? { workloadMetrics } : {}),
      ...(collectionErrors.length && !live.length ? { reason: "all configured Kubernetes collections failed" } : {}),
    };
    return this.#persist(observation, candidates, versions, cluster, snapshot);
  }

  async watch(input: ObserverScanInput, signal: AbortSignal, options: { readonly retryDelayMs?: number } = {}): Promise<void> {
    const retryDelayMs = options.retryDelayMs ?? 1_000;
    const recovered = this.#store.beginWatch(input.runId, new Date().toISOString());
    try {
      if (recovered) await this.#evidence.appendEvent(input.runId, "watch_gap", { cause: "process-interrupted", action: "full-reconcile" }, new Date().toISOString());
      let current = await this.scan(input);
      while (!signal.aborted) {
      if (!current.cluster) {
        await abortableDelay(retryDelayMs, signal);
        if (!signal.aborted) current = await this.scan(input);
        continue;
      }
      const cycle = new AbortController();
      const stopCycle = () => cycle.abort();
      signal.addEventListener("abort", stopCycle, { once: true });
      let signalFirstEvent: (() => void) | undefined;
      const firstEvent = new Promise<"event">((resolve) => { signalFirstEvent = () => resolve("event"); });
      const watches = input.namespaces.flatMap((namespace) => RESOURCE_KINDS.map(async (kind) => {
        const key = `${namespace}/${kind}`;
        const resourceVersion = current.resourceVersions[key] ?? "";
        return this.#client.watchResources(kind, namespace, resourceVersion, cycle.signal, (event) => {
          const metadata = eventObjectMetadata(event.object);
          if (event.type !== "BOOKMARK") signalFirstEvent?.();
          void this.#evidence.appendEvent(input.runId, "watch_event", {
            namespace, kind, type: event.type,
            ...(metadata.resourceVersion ? { resourceVersion: metadata.resourceVersion } : {}),
            ...(metadata.name ? { name: metadata.name } : {}),
          }, new Date().toISOString()).catch(() => undefined);
        });
      }));
      let outcome: "closed" | "gone" | "event" = "closed";
      try { outcome = await Promise.race([...watches, firstEvent]); }
      catch { outcome = "closed"; }
      cycle.abort();
      await Promise.allSettled(watches);
      signal.removeEventListener("abort", stopCycle);
      if (signal.aborted) break;
      await this.#evidence.appendEvent(input.runId, outcome === "event" ? "watch_reconcile" : "watch_gap", {
        cause: outcome === "event" ? "resource-event" : outcome === "gone" ? "resource-version-expired" : "watch-closed",
        action: "full-reconcile",
      }, new Date().toISOString());
      current = await this.scan(input);
      if (current.observation.status === "UNAVAILABLE") await abortableDelay(retryDelayMs, signal);
      }
    } finally { this.#store.endWatch(input.runId); }
  }

  async #persist(observation: ObservationRecord, candidates: readonly FindingCandidate[], versions: Readonly<Record<string, string>>, cluster?: ClusterGuardResult, git?: GitSnapshot): Promise<ObserverScanResult> {
    const recorded = this.#store.recordScan(observation, candidates);
    await this.#evidence.appendScan(observation, recorded.findings);
    return { observation, findings: recorded.findings, resourceVersions: versions, ...(cluster ? { cluster } : {}), ...(git ? { git } : {}) };
  }
}

function toFinding(delta: ResourceDelta, runId: string, observedAt: string, cluster: ClusterGuardResult, git: GitSnapshot, desired: readonly KubernetesResource[], live: readonly KubernetesResource[], rules: readonly OwnershipRule[], health: ObservationRecord["health"], redact: (value: unknown) => string): FindingCandidate {
  const key = `${delta.apiVersion}|${delta.kind}|${delta.namespace}|${delta.name}`;
  const wanted = desired.find((resource) => stableResourceKey(resource) === key);
  const observed = live.find((resource) => stableResourceKey(resource) === key);
  const resource = observed ?? wanted;
  const identityKey = `${cluster.clusterId}|${delta.kind}|${delta.namespace}|${delta.name}|${delta.fieldPath}`;
  const findingId = createHash("sha256").update(`${identityKey}|${delta.changeClass}|${delta.desiredHash}|${delta.liveHash}`).digest("hex");
  const evidenceResource = resource ?? { apiVersion: delta.apiVersion, kind: delta.kind, metadata: { name: delta.name, namespace: delta.namespace } };
  const reason = observedChangeReason(evidenceResource);
  return {
    identityKey, findingId, runId, observedAt, clusterId: cluster.clusterId,
    kind: delta.kind, namespace: delta.namespace, name: delta.name, fieldPath: delta.fieldPath,
    changeClass: delta.changeClass,
    ...(git.sourceFilesByResource[key]?.length === 1 ? { manifestFile: git.sourceFilesByResource[key]?.[0] } : {}),
    desiredHash: delta.desiredHash, liveHash: delta.liveHash,
    policyHints: { secretLikeValue: secretLikeValue(delta.desiredValue) || secretLikeValue(delta.liveValue) },
    desiredRedacted: redactField(delta.desiredValue, delta.fieldPath, delta.kind, redact),
    liveRedacted: redactField(delta.liveValue, delta.fieldPath, delta.kind, redact),
    managedFields: observedManagers(evidenceResource),
    ...(reason ? { changeReason: redact(reason) } : {}),
    ownershipMatches: matchOwnership(evidenceResource, delta.fieldPath, rules), humanActor: "UNKNOWN",
    git: { commitSha: git.commitSha, recentCommits: git.recentCommits.map((commit) => ({ sha: commit.sha, subject: redact(commit.subject) })) },
    health: { status: health?.status ?? "UNKNOWN", ...(health?.latencyMs === undefined ? {} : { latencyMs: health.latencyMs }) },
    policyResults: [],
  };
}
function secretLikeValue(value: unknown): boolean {
  if (typeof value === "string") return /(?:gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|Bearer\s+[A-Za-z0-9._~+/-]{12,}|(?:password|secret|token|api[_-]?key)\s*[:=]\s*\S+)/i.test(value);
  if (Array.isArray(value)) return value.some(secretLikeValue);
  if (typeof value === "object" && value !== null) return Object.entries(value).some(([key, entry]) => /(?:password|secret|token|credential|private.?key|authorization)/i.test(key) || secretLikeValue(entry));
  return false;
}
function redactField(value: unknown, fieldPath: string, kind: string, redact: (value: unknown) => string): unknown {
  if (value === undefined) return "[MISSING]";
  if (kind === "ConfigMap" && /(?:^|\.)data(?:\.|$)/.test(fieldPath)) return "[REDACTED]";
  if (/(?:secret|token|password|credential|private.?key|authorization|certificate)/i.test(fieldPath)) return "[REDACTED]";
  if (Array.isArray(value)) return value.map((entry, index) => redactField(entry, `${fieldPath}[${index}]`, kind, redact));
  if (typeof value === "object" && value !== null) return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, redactField(entry, `${fieldPath}.${key}`, kind, redact)]));
  return typeof value === "string" ? redact(value) : value;
}
function summarizeWorkloads(pods: readonly KubernetesResource[], live: readonly KubernetesResource[]): NonNullable<ObservationRecord["workloadMetrics"]> {
  const restartCount = pods.reduce((count, pod) => {
    const status = asRecord(pod.status);
    const containers = [...asArray(status?.containerStatuses), ...asArray(status?.initContainerStatuses)];
    return count + containers.reduce<number>((sum, item) => sum + (typeof asRecord(item)?.restartCount === "number" ? asRecord(item)?.restartCount as number : 0), 0);
  }, 0);
  const autoscalers = live.filter((resource) => resource.kind === "HorizontalPodAutoscaler").map((resource) => {
    const spec = asRecord(resource.spec);
    const ref = asRecord(spec?.scaleTargetRef);
    const status = asRecord(resource.status);
    return {
      name: resource.metadata.name,
      targetName: typeof ref?.name === "string" ? ref.name : "UNKNOWN",
      ...(typeof status?.currentReplicas === "number" ? { currentReplicas: status.currentReplicas } : {}),
      ...(typeof status?.desiredReplicas === "number" ? { desiredReplicas: status.desiredReplicas } : {}),
    };
  });
  return { podCount: pods.length, restartCount, autoscalers };
}
function eventObjectMetadata(value: unknown): { name?: string; resourceVersion?: string } {
  const metadata = asRecord(asRecord(value)?.metadata);
  return {
    ...(typeof metadata?.name === "string" ? { name: metadata.name } : {}),
    ...(typeof metadata?.resourceVersion === "string" ? { resourceVersion: metadata.resourceVersion } : {}),
  };
}
function asRecord(value: unknown): Record<string, unknown> | undefined { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
function asArray(value: unknown): unknown[] { return Array.isArray(value) ? value : []; }
function errorMessage(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("health probe timed out")), timeoutMs);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error: unknown) => { clearTimeout(timer); reject(error); });
  });
}
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); }
    signal.addEventListener("abort", done, { once: true });
  });
}


