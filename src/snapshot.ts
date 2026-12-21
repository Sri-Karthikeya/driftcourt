import { AGENT_IDS, type AgentNames, type RunSnapshot } from "./contracts.js";

export const DEFAULT_NAMES: AgentNames = {
  observer: "GARUDA",
  investigator: "RUDRA",
  steward: "KESHAVA",
};

export function createSnapshot(input: {
  readonly runId: string;
  readonly duration: RunSnapshot["duration"];
  readonly names?: AgentNames;
  readonly createdAt?: string;
}): RunSnapshot {
  if (!input.runId.trim()) throw new TypeError("runId must not be blank");
  const names = input.names ?? DEFAULT_NAMES;
  const normalized: Record<string, string> = {};
  for (const id of AGENT_IDS) {
    const name = names[id].trim();
    if (name.length < 2 || name.length > 24 || !/^[\p{L}\p{N} -]+$/u.test(name)) {
      throw new TypeError(`invalid display name for ${id}`);
    }
    const folded = name.toLocaleLowerCase("en-US");
    if (Object.values(normalized).some((existing) => existing.toLocaleLowerCase("en-US") === folded)) {
      throw new TypeError("agent display names must be unique");
    }
    normalized[id] = name;
  }
  if (input.duration.kind === "finite" && (!Number.isSafeInteger(input.duration.durationMs) || input.duration.durationMs <= 0)) {
    throw new RangeError("finite run duration must be a positive safe integer");
  }
  return {
    schemaVersion: 1,
    runId: input.runId,
    createdAt: input.createdAt ?? new Date().toISOString(),
    names: normalized as AgentNames,
    configuration: { workflowVersion: "phase1/v1" },
    duration: input.duration,
  };
}
