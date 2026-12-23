import { appendFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { createOmega, createWorkflowCheckpointer, FileWorkflowRunStore, type AgentWorkflow } from "@future-agi/omega-core";
import type { KubeClientPort } from "./collectors/kube-port.js";
import { KubernetesClient } from "./collectors/kubernetes-client.js";
import { FileObserverEvidence, Observer } from "./agents/observer.js";
import { Investigator } from "./agents/investigator.js";
import { DEFAULT_POLICY, loadPolicy } from "./engine/policy.js";
import { loadOwnershipRules } from "./engine/ownership.js";
import { ReasoningProviderRegistry } from "./providers/reasoning.js";
import { HashChainEvidenceLog, ObservationStore } from "./storage/observer-store.js";
import { VerdictStore } from "./storage/verdict-store.js";
import { createKeshavaWorkflow, type KeshavaOutcome } from "./integrations/keshava.js";
import { SonarQubeClient } from "./integrations/sonarqube.js";
import { createRedactor, ensurePrivateDir } from "./security.js";
import { buildDawnBrief, writeDawnBrief, type DeliveryReceiptSummary, type EvidenceVerificationSummary, type GeneratedDawnBrief } from "./report/dawn-brief.js";
import { deliverDawnBrief } from "./notifications/registry.js";
import type { DriftCourtConfig } from "./config.js";
import { loadProfiles } from "./profiles.js";
import { readNotes } from "./evidence-tools.js";
import { RESOURCE_KINDS } from "./collectors/kube-port.js";
import { saveSession, trimTornLines, type SessionState } from "./session.js";

export interface RunMetadata {
  readonly runId: string;
  readonly mode: "finite" | "continuous" | "once";
  readonly requestedDuration?: string;
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly elapsedMs?: number;
  readonly stoppedReason?: "completed" | "signal" | "once" | "error";
  readonly repository: string;
  readonly branch: string;
  readonly manifestPath: string;
  readonly clusterContext: string;
  readonly clusterId?: string;
  readonly namespaces: readonly string[];
  readonly agentNames: DriftCourtConfig["agents"];
  readonly outputDir: string;
  readonly notifyChannels: readonly string[];
  readonly gaps: readonly string[];
  readonly stewardOutcomes: readonly KeshavaOutcome[];
  readonly deliveries: readonly DeliveryReceiptSummary[];
  readonly warnings: readonly string[];
}

export interface RunnerOptions {
  readonly config: DriftCourtConfig;
  readonly runId?: string;
  readonly mode: "finite" | "continuous" | "once";
  readonly durationMs?: number;
  readonly requestedDuration?: string;
  readonly intervalMs: number;
  readonly repository: string;
  readonly branch: string;
  readonly manifestPath: string;
  readonly kubeContext: string;
  readonly kubeconfigPath?: string;
  readonly namespaces: readonly string[];
  readonly allowRemoteCluster?: boolean;
  readonly acknowledgeProduction?: boolean;
  readonly includePodMetrics?: boolean;
  readonly policyPath?: string;
  readonly ownershipPath?: string;
  readonly outputDir: string;
  readonly notifyChannels: readonly string[];
  readonly watch?: boolean;
  readonly healthService?: Readonly<{ namespace: string; name: string }>;
  readonly healthPath?: string;
  readonly enableKeshava?: boolean;
  readonly githubOwner?: string;
  readonly githubRepo?: string;
  readonly sonarProjectKey?: string;
  readonly authorizePublish?: boolean;
  readonly authorizeDraftPr?: boolean;
  readonly signal?: AbortSignal;
  /** Saved state of an interrupted run to continue. */
  readonly resume?: SessionState;
  /** Optional injectable client for automated testing. */
  readonly kubeClient?: KubeClientPort;
  readonly env?: NodeJS.ProcessEnv;
  readonly log?: (line: string) => void;
}

export interface RunnerResult {
  readonly runId: string;
  readonly brief: GeneratedDawnBrief;
  readonly deliveries: readonly DeliveryReceiptSummary[];
  readonly metadata: RunMetadata;
}

const SCAN_WORKFLOW: AgentWorkflow = {
  id: "driftcourt.scan",
  name: "DriftCourt scan",
  version: "scan/v1",
  entryNodeIds: ["observer"],
  outputNodeId: "steward",
  nodes: [
    { id: "observer", kind: "tool", label: "GARUDA / observer", config: { tool: "driftcourt_observe", inputFrom: "input" } },
    { id: "investigator", kind: "tool", label: "RUDRA / investigator", config: { tool: "driftcourt_investigate", inputFrom: "nodes.observer.content" } },
    { id: "steward", kind: "tool", label: "KESHAVA / steward", config: { tool: "driftcourt_steward", inputFrom: "nodes.investigator.content" } },
  ],
  edges: [
    { id: "observer-to-investigator", source: "observer", target: "investigator", kind: "next" },
    { id: "investigator-to-steward", source: "investigator", target: "steward", kind: "next" },
  ],
};

export async function loadDotEnv(envPath: string, target: NodeJS.ProcessEnv = process.env): Promise<void> {
  const raw = await readFile(envPath, "utf8").catch((err: NodeJS.ErrnoException) => {
    if (err.code === "ENOENT") return "";
    throw err;
  });
  for (const rawLine of raw.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (target[key] !== undefined && target[key] !== "") continue;
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith("\"") && value.endsWith("\"")) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    target[key] = value;
  }
}

export function generateRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  const suffix = randomBytes(3).toString("hex");
  return `dc-${stamp}-${suffix}`;
}

export async function runDriftCourt(options: RunnerOptions): Promise<RunnerResult> {
  const redact = createRedactor();
  const env = options.env ?? process.env;
  await loadDotEnv(join(resolve(options.config.dataDir), ".env"), env);

  const resumed = options.resume;
  const runId = resumed?.runId ?? options.runId ?? generateRunId();
  const privateDataDir = await ensurePrivateDir(resolve(options.config.dataDir));
  const privateRunDir = await ensurePrivateDir(join(privateDataDir, "runs", runId));
  const publicRunDir = join(resolve(options.outputDir), runId);
  await mkdir(publicRunDir, { recursive: true });
  const eventsLogPath = join(publicRunDir, "events.log");

  const log = async (message: string): Promise<void> => {
    const line = `[${new Date().toISOString()}] ${redact(message)}`;
    (options.log ?? ((l) => console.log(l)))(line);
    await appendFile(eventsLogPath, `${line}\n`, "utf8").catch(() => undefined);
  };

  const policy = options.policyPath ? await loadPolicy(options.policyPath) : DEFAULT_POLICY;
  const ownership = options.ownershipPath ? await loadOwnershipRules(options.ownershipPath) : [];

  const observerStore = new ObservationStore(join(privateRunDir, "observer.sqlite"));
  const verdictStore = new VerdictStore(join(privateRunDir, "verdicts.sqlite"));
  const evidence = new FileObserverEvidence(privateRunDir);
  const verdictEvidence = new HashChainEvidenceLog(join(privateRunDir, "verdicts.jsonl"));
  const eventsChain = new HashChainEvidenceLog(join(privateRunDir, "events.jsonl"));
  const registry = new ReasoningProviderRegistry();

  const kube = options.kubeClient ?? new KubernetesClient(options.kubeContext, options.kubeconfigPath);
  const observer = new Observer(kube, observerStore, evidence, ownership);
  const investigator = new Investigator(policy, verdictStore, verdictEvidence, eventsChain, registry, options.config.providers.investigatorProfile);

  const keshavaWorkflow = options.enableKeshava
    ? createKeshavaWorkflow({
        repositoryPath: resolve(options.repository),
        privateRoot: await ensurePrivateDir(join(privateRunDir, "keshava")),
        worktreeRoot: await ensurePrivateDir(join(privateDataDir, "worktrees", runId)),
        ledgerPath: join(privateRunDir, "steward.sqlite"),
        baseRef: options.branch,
        owner: options.githubOwner ?? "",
        repository: options.githubRepo ?? "",
        projectKey: options.sonarProjectKey ?? "",
        prTitle: `DriftCourt approved hotfix sync (${runId})`,
        rollbackNote: `Revert this PR to restore the previous desired Git manifest state.`,
        agentDisplayName: options.config.agents.steward,
        verdicts: verdictStore,
        findings: observerStore,
        policy,
        kube,
        tirion: {
          binary: options.config.codingAgent.tirion.bin,
          accessProfile: options.config.codingAgent.tirion.accessProfile,
        },
        ...(env.DRIFTCOURT_SONAR_TOKEN
          ? {
              sonarClient: new SonarQubeClient({
                token: env.DRIFTCOURT_SONAR_TOKEN,
                ...(env.DRIFTCOURT_SONAR_URL ? { baseUrl: env.DRIFTCOURT_SONAR_URL } : {}),
              }),
            }
          : {}),
        authorizePublish: options.authorizePublish ?? false,
        authorizeDraftPr: options.authorizeDraftPr ?? false,
      })
    : undefined;

  // Only active time counts toward --duration; time while the process was down does not.
  const segmentStartMs = Date.now();
  const activeBeforeMs = resumed?.activeMs ?? 0;
  const startedAt = resumed?.startedAt ?? new Date(segmentStartMs).toISOString();
  const deadlineMs = options.mode === "finite" && options.durationMs ? segmentStartMs + Math.max(0, options.durationMs - activeBeforeMs) : undefined;
  const gaps: string[] = [...(resumed?.gaps ?? [])];
  const warnings: string[] = [...(resumed?.warnings ?? [])];
  const stewardOutcomes: KeshavaOutcome[] = [...(resumed?.stewardOutcomes ?? [])];
  let scanNumber = resumed?.scanNumber ?? 0;
  if (resumed) {
    const downSeconds = Math.max(0, Math.round((segmentStartMs - Date.parse(resumed.heartbeatAt)) / 1000));
    gaps.push(`RESUMED after about ${downSeconds}s without a heartbeat`);
    for (const name of await trimTornLines(privateRunDir)) gaps.push(`Unfinished last line removed from ${name}`);
  }
  const processedStewardTasks = new Set<string>();

  const controller = new AbortController();
  const onExternalAbort = () => controller.abort();
  options.signal?.addEventListener("abort", onExternalAbort, { once: true });

  let stoppedReason: NonNullable<RunMetadata["stoppedReason"]> = options.mode === "once" ? "once" : "completed";
  const onSignal = () => {
    stoppedReason = "signal";
    void log("Stop signal received; draining and generating Dawn Brief...");
    controller.abort();
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  const metaPath = join(privateRunDir, "run.json");
  const baseMeta: RunMetadata = {
    runId,
    mode: options.mode,
    ...(options.requestedDuration ? { requestedDuration: options.requestedDuration } : {}),
    startedAt,
    repository: resolve(options.repository),
    branch: options.branch,
    manifestPath: options.manifestPath,
    clusterContext: options.kubeContext,
    namespaces: [...options.namespaces],
    agentNames: options.config.agents,
    outputDir: publicRunDir,
    notifyChannels: [...options.notifyChannels],
    gaps,
    stewardOutcomes,
    deliveries: [],
    warnings,
  };
  await writeFile(metaPath, JSON.stringify(baseMeta, null, 2), { mode: 0o600 });

  await log(`DriftCourt started | runId=${runId} mode=${options.mode}${options.requestedDuration ? ` duration=${options.requestedDuration}` : ""} interval=${options.intervalMs}ms namespaces=${options.namespaces.join(",")} agents=${options.config.agents.observer}/${options.config.agents.investigator}/${options.config.agents.steward}`);

  let lastClusterId: string | undefined;

  const { signal: _signal, kubeClient: _kube, env: _env, log: _log, resume: _resume, ...saved } = options;
  const snapshot = (status: SessionState["status"]): SessionState => ({
    options: {
      ...saved,
      repository: resolve(options.repository),
      outputDir: resolve(options.outputDir),
      config: { ...options.config, dataDir: resolve(options.config.dataDir) },
      ...(options.kubeconfigPath ? { kubeconfigPath: resolve(options.kubeconfigPath) } : {}),
      ...(options.policyPath ? { policyPath: resolve(options.policyPath) } : {}),
      ...(options.ownershipPath ? { ownershipPath: resolve(options.ownershipPath) } : {}),
    },
    runId, startedAt, pid: process.pid, heartbeatAt: new Date().toISOString(),
    activeMs: activeBeforeMs + Date.now() - segmentStartMs,
    scanNumber, status, gaps, warnings, stewardOutcomes,
  });
  // Saves are chained so two writers never share the temporary file.
  let saving: Promise<void> = Promise.resolve();
  const checkpoint = (status: SessionState["status"] = "running"): Promise<void> => {
    saving = saving.then(() => saveSession(options.config.dataDir, snapshot(status)))
      .catch((error: unknown) => log(`WARN session state not saved: ${error instanceof Error ? error.message : String(error)}`));
    return saving;
  };
  await checkpoint();
  const heartbeat = setInterval(() => void checkpoint(), 10_000);
  let lastHeartbeatMs = Date.now();
  const scanInput = {
    runId,
    repository: resolve(options.repository),
    branch: options.branch,
    manifestPath: options.manifestPath,
    contextName: options.kubeContext,
    namespaces: options.namespaces,
    ...(options.allowRemoteCluster !== undefined ? { allowRemoteCluster: options.allowRemoteCluster } : {}),
    ...(options.acknowledgeProduction !== undefined ? { acknowledgeProduction: options.acknowledgeProduction } : {}),
    ...(options.includePodMetrics !== undefined ? { includePodMetrics: options.includePodMetrics } : {}),
    ...(options.healthService ? { healthService: options.healthService } : {}),
    ...(options.healthPath ? { healthPath: options.healthPath } : {}),
  };
  let versions: Readonly<Record<string, string>> = {};

  /** Sleeps until the next scan. With --watch, a live change ends the wait early. */
  const waitForNextScan = async (sleepMs: number): Promise<void> => {
    if (!options.watch) return abortableSleep(sleepMs, controller.signal);
    const cycle = new AbortController();
    const changed = new AbortController();
    const watches = options.namespaces.flatMap((namespace) => RESOURCE_KINDS.map(async (kind) => {
      const version = versions[`${namespace}/${kind}`];
      if (!version) return;
      await kube.watchResources(kind, namespace, version, cycle.signal, (event) => {
        if (event.type === "ADDED" || event.type === "MODIFIED" || event.type === "DELETED") changed.abort();
      }).catch(() => undefined);
    }));
    // The short minimum stops a busy cluster from causing back-to-back scans.
    const minimum = Math.min(5_000, sleepMs);
    await abortableSleep(minimum, controller.signal);
    await abortableSleep(sleepMs - minimum, AbortSignal.any([controller.signal, changed.signal]));
    cycle.abort();
    await Promise.allSettled(watches);
  };

  type Scan = Awaited<ReturnType<Observer["scan"]>>;
  type Judged = Awaited<ReturnType<Investigator["investigate"]>>;
  const workflowStore = new FileWorkflowRunStore(join(privateRunDir, "omega-runs.json"));
  const checkpointer = createWorkflowCheckpointer({ store: workflowStore, durability: "sync" });

  /** One scan is one Omega workflow run: GARUDA, then RUDRA, then KESHAVA. */
  const runScan = async (scanNumber: number): Promise<void> => {
    let result: Scan | undefined;
    const judged: { finding: Scan["findings"][number]; verdict: Judged }[] = [];
    let failure: unknown;
    let stewardRan = false;
    const step = (name: string, execute: () => Promise<{ count: number }>) => ({
      name,
      description: `DriftCourt ${name}`,
      inputSchema: { type: "object" as const, additionalProperties: true },
      mutating: true,
      execute: async () => {
        // A failed step must stop the later agents.
        if (failure) throw failure;
        try { return await execute(); } catch (error) { failure = error; throw error; }
      },
    });
    const harness = createOmega({ tools: [
      step("driftcourt_observe", async () => {
        result = await observer.scan(scanInput);
        versions = result.resourceVersions;
        if (result.cluster?.clusterId) lastClusterId = result.cluster.clusterId;
        await log(`${options.config.agents.observer} scan #${scanNumber}: status=${result.observation.status} resources=${result.observation.resourceCount} findings=${result.findings.length}${result.observation.reason ? ` reason=${result.observation.reason}` : ""}`);
        return { count: result.findings.length };
      }),
      step("driftcourt_investigate", async () => {
        for (const finding of result?.findings ?? []) {
          const verdict = await investigator.investigate(finding, options.config.providers);
          judged.push({ finding, verdict });
          await log(`${options.config.agents.investigator} verdict: ${finding.kind}/${finding.namespace}/${finding.name} ${finding.fieldPath} => ${verdict.verdict}`);
        }
        return { count: judged.length };
      }),
      step("driftcourt_steward", async () => {
        stewardRan = true;
        let handled = 0;
        for (const { finding, verdict } of judged) {
          if (verdict.verdict !== "ADOPT_CANDIDATE" || !verdict.stewardTask) continue;
          // A partial read can hide an autoscaler, so never publish from one.
          if (!keshavaWorkflow || result?.observation.status !== "DRIFT") {
            const note = `ADOPT_CANDIDATE ${finding.kind}/${finding.namespace}/${finding.name} ${finding.fieldPath} ${keshavaWorkflow ? "held: the cluster read was incomplete." : "awaits --enable-keshava or human PR."}`;
            if (!warnings.includes(note)) warnings.push(note);
            continue;
          }
          if (processedStewardTasks.has(verdict.stewardTask.taskId)) continue;
          processedStewardTasks.add(verdict.stewardTask.taskId);
          await log(`${options.config.agents.steward} starting task ${verdict.stewardTask.taskId.slice(0, 12)} on ${verdict.stewardTask.allowedFiles.join(", ")}`);
          const outcome = await keshavaWorkflow.run(verdict.stewardTask);
          const earlier = stewardOutcomes.findIndex((entry) => entry.taskId === outcome.taskId);
          if (earlier >= 0) stewardOutcomes.splice(earlier, 1, outcome);
          else stewardOutcomes.push(outcome);
          await checkpoint();
          handled += 1;
          await log(`${options.config.agents.steward} task ${outcome.taskId.slice(0, 12)} => ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ""}${outcome.prUrl ? ` ${outcome.prUrl}` : ""}`);
        }
        return { count: handled };
      }),
    ] });
    await harness.runWorkflow(SCAN_WORKFLOW, { runId, scanNumber }, { threadId: `${runId}:${scanNumber}`, checkpointer });
    if (failure) throw failure;
    if (!stewardRan) throw new Error("Omega workflow stopped before all three agents ran");
  };

  try {
    while (!controller.signal.aborted) {
      const nowMs = Date.now();
      if (nowMs - lastHeartbeatMs > Math.max(90_000, options.intervalMs * 3)) {
        const gapMsg = `HOST_SUSPEND_SUSPECTED (${Math.round((nowMs - lastHeartbeatMs) / 1000)}s gap)`;
        gaps.push(gapMsg);
        await log(`WARN ${gapMsg}`);
      }
      lastHeartbeatMs = nowMs;

      scanNumber += 1;
      await checkpoint();
      await runScan(scanNumber);
      // A long KESHAVA wait is not a host suspend.
      lastHeartbeatMs = Date.now();

      if (options.mode === "once") {
        stoppedReason = "once";
        break;
      }
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
        stoppedReason = "completed";
        await log("Finite duration reached; finalizing Dawn Brief...");
        break;
      }

      const sleepMs = deadlineMs !== undefined ? Math.min(options.intervalMs, Math.max(0, deadlineMs - Date.now())) : options.intervalMs;
      if (sleepMs > 0) await waitForNextScan(sleepMs);
      if (controller.signal.aborted && stoppedReason !== "signal") {
        stoppedReason = "signal";
      }
    }
  } catch (error) {
    stoppedReason = "error";
    const msg = redact(error instanceof Error ? error.message : String(error));
    warnings.push(`Runner error: ${msg}`);
    await log(`ERROR ${msg}`);
  } finally {
    clearInterval(heartbeat);
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    options.signal?.removeEventListener("abort", onExternalAbort);
  }

  const endedAtMs = Date.now();
  const endedAt = new Date(endedAtMs).toISOString();
  const elapsedMs = activeBeforeMs + Math.max(0, endedAtMs - segmentStartMs);

  const verification = await verifyEvidenceStreams(evidence, verdictEvidence, eventsChain);
  const briefInput = {
    runId,
    mode: options.mode,
    ...(options.requestedDuration ? { requestedDuration: options.requestedDuration } : {}),
    startedAt,
    endedAt,
    elapsedMs,
    stoppedReason,
    repository: resolve(options.repository),
    branch: options.branch,
    clusterContext: options.kubeContext,
    ...(lastClusterId ? { clusterId: lastClusterId } : {}),
    namespaces: options.namespaces,
    agentNames: options.config.agents,
    observations: observerStore.observations(runId),
    findings: observerStore.findings(),
    verdicts: verdictStore.all(),
    stewardOutcomes,
    gaps,
    evidenceVerification: verification,
    warnings: [...warnings, ...await readNotes(privateRunDir)],
    profiles: await loadProfiles(options.config.dataDir),
  };

  let brief = await writeDawnBrief(publicRunDir, briefInput);
  const deliveries = options.notifyChannels.length > 0
    ? await deliverDawnBrief(brief, options.notifyChannels, env)
    : [];
  if (deliveries.length > 0) {
    brief = await writeDawnBrief(publicRunDir, { ...briefInput, deliveries });
  }

  const finalMeta: RunMetadata = {
    ...baseMeta,
    endedAt,
    elapsedMs,
    stoppedReason,
    ...(lastClusterId ? { clusterId: lastClusterId } : {}),
    gaps,
    stewardOutcomes,
    deliveries,
    warnings,
  };
  await writeFile(metaPath, JSON.stringify(finalMeta, null, 2), { mode: 0o600 });

  observerStore.close();
  verdictStore.close();
  keshavaWorkflow?.close();
  await checkpoint(stoppedReason);

  await log(`Dawn Brief saved: ${brief.htmlPath}`);
  await log(`Markdown report: ${brief.markdownPath}`);
  if (deliveries.length > 0) {
    await log(`Deliveries: ${deliveries.map((d) => `${d.channel}=${d.status}`).join(", ")}`);
  }

  return { runId, brief, deliveries, metadata: finalMeta };
}

export async function generateRunReport(dataDir: string, runId: string, notifyChannels: readonly string[] = [], env: NodeJS.ProcessEnv = process.env): Promise<{ brief: GeneratedDawnBrief; deliveries: readonly DeliveryReceiptSummary[] }> {
  await loadDotEnv(join(resolve(dataDir), ".env"), env);
  const privateRunDir = join(resolve(dataDir), "runs", runId);
  const meta = JSON.parse(await readFile(join(privateRunDir, "run.json"), "utf8")) as RunMetadata;
  const observerStore = new ObservationStore(join(privateRunDir, "observer.sqlite"));
  const verdictStore = new VerdictStore(join(privateRunDir, "verdicts.sqlite"));
  const evidence = new FileObserverEvidence(privateRunDir);
  const verdictEvidence = new HashChainEvidenceLog(join(privateRunDir, "verdicts.jsonl"));
  const eventsChain = new HashChainEvidenceLog(join(privateRunDir, "events.jsonl"));
  try {
    const verification = await verifyEvidenceStreams(evidence, verdictEvidence, eventsChain);
    const briefInput = {
      runId: meta.runId,
      mode: meta.mode,
      ...(meta.requestedDuration ? { requestedDuration: meta.requestedDuration } : {}),
      startedAt: meta.startedAt,
      endedAt: meta.endedAt ?? new Date().toISOString(),
      elapsedMs: meta.elapsedMs ?? 0,
      stoppedReason: meta.stoppedReason ?? "completed",
      repository: meta.repository,
      branch: meta.branch,
      clusterContext: meta.clusterContext,
      ...(meta.clusterId ? { clusterId: meta.clusterId } : {}),
      namespaces: meta.namespaces,
      agentNames: meta.agentNames,
      observations: observerStore.observations(runId),
      findings: observerStore.findings(),
      verdicts: verdictStore.all(),
      stewardOutcomes: meta.stewardOutcomes,
      gaps: meta.gaps,
      evidenceVerification: verification,
      warnings: [...meta.warnings, ...await readNotes(privateRunDir)],
      profiles: await loadProfiles(dataDir),
      deliveries: meta.deliveries,
    };
    let brief = await writeDawnBrief(meta.outputDir, briefInput);
    const deliveries = notifyChannels.length > 0 ? await deliverDawnBrief(brief, notifyChannels, env) : [];
    if (deliveries.length > 0) {
      brief = await writeDawnBrief(meta.outputDir, { ...briefInput, deliveries: [...meta.deliveries, ...deliveries] });
    }
    return { brief, deliveries };
  } finally {
    observerStore.close();
    verdictStore.close();
  }
}

export async function verifyRunEvidence(dataDir: string, runId: string): Promise<readonly EvidenceVerificationSummary[]> {
  const privateRunDir = join(resolve(dataDir), "runs", runId);
  const evidence = new FileObserverEvidence(privateRunDir);
  const verdictEvidence = new HashChainEvidenceLog(join(privateRunDir, "verdicts.jsonl"));
  const eventsChain = new HashChainEvidenceLog(join(privateRunDir, "events.jsonl"));
  return verifyEvidenceStreams(evidence, verdictEvidence, eventsChain);
}

async function verifyEvidenceStreams(
  evidence: FileObserverEvidence,
  verdictEvidence: HashChainEvidenceLog,
  eventsChain: HashChainEvidenceLog,
): Promise<readonly EvidenceVerificationSummary[]> {
  const obsChains = await evidence.verify();
  const out: EvidenceVerificationSummary[] = Object.entries(obsChains).map(([stream, res]) => ({
    stream,
    valid: res.valid,
    count: res.count,
    ...(res.error ? { error: res.error } : {}),
  }));
  const vRes = await verdictEvidence.verify();
  out.push({ stream: "verdicts", valid: vRes.valid, count: vRes.count, ...(vRes.error ? { error: vRes.error } : {}) });
  const eRes = await eventsChain.verify();
  out.push({ stream: "investigator-events", valid: eRes.valid, count: eRes.count, ...(eRes.error ? { error: eRes.error } : {}) });
  return out;
}

export function createTestBriefForChannelTest(agentNames: DriftCourtConfig["agents"], outputDir: string): Promise<GeneratedDawnBrief> {
  const now = new Date().toISOString();
  return writeDawnBrief(outputDir, {
    runId: "channel-test",
    mode: "once",
    startedAt: now,
    endedAt: now,
    elapsedMs: 1000,
    stoppedReason: "once",
    repository: "driftcourt-channel-test",
    branch: "main",
    clusterContext: "test-cluster",
    namespaces: ["demo"],
    agentNames,
    observations: [{ runId: "channel-test", observedAt: now, status: "CLEAN", resourceCount: 1, warnings: [] }],
    findings: [],
    verdicts: [],
    stewardOutcomes: [],
    gaps: [],
    evidenceVerification: [{ stream: "test", valid: true, count: 1 }],
    warnings: ["This is a test notification from `driftcourt channels test`."],
  });
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolveSleep) => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal.removeEventListener("abort", done); resolveSleep(); }
    signal.addEventListener("abort", done, { once: true });
  });
}
