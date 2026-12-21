import { createOmega, createWorkflowCheckpointer, FileWorkflowRunStore, type AgentWorkflow, type JsonObject, type JsonValue, type ToolDefinition } from "@future-agi/omega-core";
import { garuda, keshava, rudra } from "./agents.js";
import { type RunInput, validateRunInput, type RunSnapshot } from "./contracts.js";
import { checkpointDuration, createDurationState, resumeDuration } from "./duration.js";
import { OperationStore, operationPayloadHash, type AgentStepInput, type StepId } from "./store.js";

export const PHASE1_WORKFLOW: AgentWorkflow = {
  id: "driftcourt.phase1.foundation",
  name: "DriftCourt deterministic foundation",
  version: "phase1/v1",
  entryNodeIds: ["observer"],
  outputNodeId: "steward",
  nodes: [
    { id: "observer", kind: "tool", label: "GARUDA / observer", config: { tool: "driftcourt_observer", inputFrom: "input" } },
    { id: "investigator", kind: "tool", label: "RUDRA / investigator", config: { tool: "driftcourt_investigator", inputFrom: "nodes.observer.content" } },
    { id: "steward", kind: "tool", label: "KESHAVA / steward", config: { tool: "driftcourt_steward", inputFrom: "nodes.investigator.content" } },
  ],
  edges: [
    { id: "observer-to-investigator", source: "observer", target: "investigator", kind: "next" },
    { id: "investigator-to-steward", source: "investigator", target: "steward", kind: "next" },
  ],
};


export interface RunResult {
  readonly runId: string;
  readonly omegaRunId: string;
  readonly output: unknown;
  readonly stepIds: readonly string[];
  readonly snapshot: RunSnapshot;
  readonly duration: ReturnType<typeof createDurationState>;
}

function makeTools(options: Pick<DurableRunnerOptions, "store" | "crashAt" | "crashAfterDoneAt" | "crashMarker">): readonly ToolDefinition<JsonObject, JsonValue>[] {
  const steps = [
    defineStepTool("driftcourt_observer", "observer", (input) => garuda(validateRunInput(input))),
    defineStepTool("driftcourt_investigator", "investigator", (input) => rudra(input)),
    defineStepTool("driftcourt_steward", "steward", (input) => keshava(input)),
  ];
  return steps.map((step) => ({
    name: step.name,
    description: step.description,
    inputSchema: step.inputSchema,
    annotations: step.annotations,
    mutating: true,
    execute: async (input) => {
      const typed = input as unknown as AgentStepInput;
      const runId = runIdFrom(typed);
      const payloadHash = operationPayloadHash(typed);
      const key = `${runId}:${step.id}`;
      const state = options.store.begin(key, step.id, payloadHash, new Date().toISOString());
      if (state === "DONE") return options.store.operationResult(key) as JsonValue;
      if (options.crashAt === step.id && options.crashMarker) await crashPoint(options.crashMarker);
      const result = step.run(typed);
      options.store.complete(key, payloadHash, result, new Date().toISOString());
      if (options.crashAfterDoneAt === step.id && options.crashMarker) await crashPoint(options.crashMarker);
      return result as unknown as JsonValue;
    },
  }));
}

interface StepTool {
  readonly id: StepId;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: JsonObject;
  readonly annotations: { readonly idempotent: true };
  readonly run: (input: AgentStepInput) => object;
}

function defineStepTool(name: string, id: StepId, run: StepTool["run"]): StepTool {
  return {
    id,
    name,
    description: `Run the deterministic Phase 1 ${id} agent step.`,
    inputSchema: { type: "object", additionalProperties: true },
    annotations: { idempotent: true },
    run,
  };
}

function runIdFrom(input: AgentStepInput): string {
  if ("runId" in input && typeof input.runId === "string") return input.runId;
  if ("evidence" in input && typeof input.evidence.runId === "string") return input.evidence.runId;
  throw new TypeError("agent handoff is missing runId");
}

async function crashPoint(marker: string): Promise<never> {
  const { writeFile } = await import("node:fs/promises");
  await writeFile(marker, "entered in-flight step\n", { flag: "wx" });
  await new Promise<never>(() => undefined);
  throw new Error("unreachable");
}

export interface DurableRunnerOptions {
  readonly dataDir: string;
  readonly store: OperationStore;
  readonly crashAt?: StepId;
  readonly crashAfterDoneAt?: StepId;
  readonly crashMarker?: string;
  readonly now?: () => number;
}

function unwrapToolContent(value: unknown): unknown {
  if (typeof value === "object" && value !== null && "content" in value) return value.content;
  return value;
}

export async function runDurableWorkflow(input: RunInput, snapshot: RunSnapshot, options: DurableRunnerOptions): Promise<RunResult> {
  if (input.runId !== snapshot.runId) {
    throw new Error(`run ID mismatch: input ${input.runId} does not match snapshot ${snapshot.runId}`);
  }
  const now = options.now ?? Date.now;
  const workflowStore = new FileWorkflowRunStore(`${options.dataDir}/omega-runs.json`);
  const checkpointer = createWorkflowCheckpointer({ store: workflowStore, durability: "sync" });
  const toolOptions: Pick<DurableRunnerOptions, "store" | "crashAt" | "crashAfterDoneAt" | "crashMarker"> = {
    store: options.store,
    ...(options.crashAt ? { crashAt: options.crashAt } : {}),
    ...(options.crashAfterDoneAt ? { crashAfterDoneAt: options.crashAfterDoneAt } : {}),
    ...(options.crashMarker ? { crashMarker: options.crashMarker } : {}),
  };
  const harness = createOmega({ tools: makeTools(toolOptions) });
  const existing = options.store.loadSnapshot(input.runId);
  if (existing && JSON.stringify(existing.snapshot) !== JSON.stringify(snapshot)) {
    throw new Error(`run snapshot is immutable: ${input.runId}`);
  }
  let duration = existing ? resumeDuration(existing.duration, now()) : createDurationState(snapshot, now());
  if (!existing) options.store.saveSnapshot(snapshot, duration);
  else options.store.saveDuration(input.runId, duration);

  const completed = (await workflowStore.listByThread(input.runId)).find((record) => record.status === "succeeded");
  if (completed) {
    const saved = options.store.loadSnapshot(input.runId);
    return {
      runId: input.runId,
      omegaRunId: completed.id,
      output: unwrapToolContent(completed.run.output),
      stepIds: completed.run.steps.map((step) => step.nodeId),
      snapshot,
      duration: saved?.duration ?? duration,
    };
  }
  const omegaInput: JsonObject = { runId: input.runId, fixture: { ...input.fixture } };
  const output = await harness.runWorkflow(PHASE1_WORKFLOW, omegaInput, {
    threadId: input.runId,
    checkpointer,
    onEvent: (event) => {
      if (event.kind === "workflow.checkpointed") {
        duration = checkpointDuration(duration, now());
        options.store.saveDuration(input.runId, duration);
      }
    },
  });
  const finalState = await harness.getWorkflowState(input.runId, { checkpointer });
  return {
    runId: input.runId,
    omegaRunId: finalState?.runId ?? output.id,
    output: unwrapToolContent(output.output),
    stepIds: output.steps.map((step) => step.nodeId),
    snapshot,
    duration,
  };
}
