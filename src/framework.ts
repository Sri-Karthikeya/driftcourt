import { createHash } from "node:crypto";
import { z } from "zod";

export const AgentDefinitionSchema = z.object({
  id: z.enum(["observer", "investigator", "steward"]),
  displayName: z.string().min(2).max(24),
  role: z.string().min(1),
  instructionTemplate: z.string().min(1),
  persona: z.enum(["calm", "blunt", "relaxed"]),
  toolAllowlist: z.array(z.string()),
  inputSchema: z.custom<z.ZodType>((value) => value instanceof z.ZodType),
  outputSchema: z.custom<z.ZodType>((value) => value instanceof z.ZodType),
  reasoningProfile: z.string().optional(),
});
export type AgentDefinition = z.infer<typeof AgentDefinitionSchema>;

const runInputSchema = z.object({ runId: z.string().min(1), fixture: z.object({ desiredRevision: z.string(), observedRevision: z.string() }) });
const evidenceSchema = z.object({ protocol: z.literal("driftcourt/evidence/v1"), runId: z.string().min(1), desiredRevision: z.string(), observedRevision: z.string(), differs: z.boolean() });
const verdictSchema = z.object({ protocol: z.literal("driftcourt/verdict/v1"), runId: z.string().min(1), evidence: evidenceSchema, verdict: z.enum(["NEEDS_HUMAN", "NO_CHANGE"]) }).superRefine((value, ctx) => {
  if (value.runId !== value.evidence.runId) ctx.addIssue({ code: "custom", path: ["runId"], message: "must match nested evidence runId" });
});
const outcomeSchema = z.object({ protocol: z.literal("driftcourt/steward-outcome/v1"), runId: z.string().min(1), verdict: z.enum(["NEEDS_HUMAN", "NO_CHANGE"]), status: z.enum(["BLOCKED", "NO_ACTION"]), reason: z.string() }).superRefine((value, ctx) => {
  if ((value.verdict === "NO_CHANGE") !== (value.status === "NO_ACTION")) ctx.addIssue({ code: "custom", path: ["status"], message: "does not match verdict" });
});


export type ToolKind = "read" | "git-write" | "external-write" | "local-write";
export interface ToolDefinition<I, O> {
  readonly name: string;
  readonly kind: ToolKind;
  readonly input: (value: unknown) => I;
  readonly execute: (input: I) => Promise<O> | O;
}
export interface ToolCallLog { readonly agent: string; readonly tool: string; readonly argumentHash: string; readonly status: "ok" | "error" | "denied"; readonly durationMs: number }
export const TOOL_ALLOWLISTS = {
  observer: ["evidence.read", "cluster.read", "git.read", "normalize", "redact", "evidence.write"],
  investigator: ["evidence.read", "policy.evaluate", "ownership.read", "git.read", "reasoning.generate", "verdict.write"],
  steward: ["coding.run", "git.task-write", "github.pr-write", "sonar.read", "manifest.validate", "cluster.read", "evidence.read"],
} as const;

export const AGENT_DEFINITIONS: readonly AgentDefinition[] = AgentDefinitionSchema.array().parse([
  { id: "observer", displayName: "GARUDA", role: "Observe fixture evidence without mutations.", instructionTemplate: "Collect and report only recorded observations.", persona: "calm", toolAllowlist: [...TOOL_ALLOWLISTS.observer], inputSchema: runInputSchema, outputSchema: evidenceSchema },
  { id: "investigator", displayName: "RUDRA", role: "Classify evidence within deterministic policy.", instructionTemplate: "Use only supplied evidence; preserve unknowns.", persona: "blunt", toolAllowlist: [...TOOL_ALLOWLISTS.investigator], inputSchema: evidenceSchema, outputSchema: verdictSchema, reasoningProfile: "reasoning-default" },
  { id: "steward", displayName: "KESHAVA", role: "Hold or act only within approved task boundaries.", instructionTemplate: "Never mutate the cluster; leave unsafe work blocked.", persona: "relaxed", toolAllowlist: [...TOOL_ALLOWLISTS.steward], inputSchema: verdictSchema, outputSchema: outcomeSchema },
]);

export class ToolRegistry {
  readonly #tools = new Map<string, ToolDefinition<unknown, unknown>>();
  readonly #logs: ToolCallLog[] = [];
  register<I, O>(tool: ToolDefinition<I, O>): void {
    if (!tool.name || this.#tools.has(tool.name)) throw new Error(`duplicate or empty tool name: ${tool.name}`);
    if (tool.name.startsWith("cluster.") && tool.kind !== "read") throw new Error("cluster mutation tools are forbidden");
    this.#tools.set(tool.name, tool as ToolDefinition<unknown, unknown>);
  }
  async call(agent: keyof typeof TOOL_ALLOWLISTS, name: string, rawInput: unknown): Promise<unknown> {
    const started = Date.now();
    const argumentHash = createHash("sha256").update(stableJson(rawInput)).digest("hex");
    if (!(TOOL_ALLOWLISTS[agent] as readonly string[]).includes(name)) {
      this.#logs.push({ agent, tool: name, argumentHash, status: "denied", durationMs: Date.now() - started });
      throw new Error(`${agent} is not allowed to call ${name}`);
    }
    const tool = this.#tools.get(name);
    if (!tool) {
      this.#logs.push({ agent, tool: name, argumentHash, status: "denied", durationMs: Date.now() - started });
      throw new Error(`tool is not registered: ${name}`);
    }
    try {
      const result = await tool.execute(tool.input(rawInput));
      this.#logs.push({ agent, tool: name, argumentHash, status: "ok", durationMs: Date.now() - started });
      return result;
    } catch (error) {
      this.#logs.push({ agent, tool: name, argumentHash, status: "error", durationMs: Date.now() - started });
      throw error;
    }
  }
  list(): readonly { name: string; kind: ToolKind }[] { return [...this.#tools.values()].map(({ name, kind }) => ({ name, kind })); }
  logs(): readonly ToolCallLog[] { return [...this.#logs]; }
}
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}
