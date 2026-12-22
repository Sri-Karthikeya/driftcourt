export const AGENT_IDS = ["observer", "investigator", "steward"] as const;
export type AgentId = (typeof AGENT_IDS)[number];
export type AgentNames = Readonly<Record<AgentId, string>>;

export interface RunInput {
  readonly runId: string;
  readonly fixture: Readonly<{ desiredRevision: string; observedRevision: string }>;
}

export interface EvidenceBundle {
  readonly protocol: "driftcourt/evidence/v1";
  readonly runId: string;
  readonly observedRevision: string;
  readonly desiredRevision: string;
  readonly differs: boolean;
}

export type Verdict = "NEEDS_HUMAN" | "NO_CHANGE";

export interface InvestigatorHandoff {
  readonly protocol: "driftcourt/verdict/v1";
  readonly runId: string;
  readonly evidence: EvidenceBundle;
  readonly verdict: Verdict;
}

export interface StewardOutcome {
  readonly protocol: "driftcourt/steward-outcome/v1";
  readonly runId: string;
  readonly verdict: Verdict;
  readonly status: "BLOCKED" | "NO_ACTION";
  readonly reason: string;
}

export interface RunSnapshot {
  readonly schemaVersion: 1;
  readonly runId: string;
  readonly createdAt: string;
  readonly names: AgentNames;
  readonly configuration: Readonly<{ workflowVersion: "phase1/v1" }>;
  readonly duration:
    | Readonly<{ kind: "finite"; durationMs: number }>
    | Readonly<{ kind: "continuous" }>;
}

export interface DurationState {
  readonly remainingActiveMs: number | null;
  readonly lastCheckpointAtMs: number;
  readonly totalObservedDowntimeMs: number;
  readonly downtimeEstimateIsConservative: true;
  readonly clockRollbackDetected?: true;
}

export function validateRunInput(value: unknown): RunInput {
  if (!isRecord(value) || typeof value.runId !== "string" || value.runId.length === 0) {
    throw new TypeError("runId must be a non-empty string");
  }
  if (!isRecord(value.fixture) || typeof value.fixture.desiredRevision !== "string" ||
      typeof value.fixture.observedRevision !== "string") {
    throw new TypeError("fixture must contain desiredRevision and observedRevision strings");
  }
  return {
    runId: value.runId,
    fixture: {
      desiredRevision: value.fixture.desiredRevision,
      observedRevision: value.fixture.observedRevision,
    },
  };
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
