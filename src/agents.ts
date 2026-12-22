import type { KeshavaOutcome, KeshavaWorkflow } from "./integrations/keshava.js";
import {
  type EvidenceBundle,
  type InvestigatorHandoff,
  type RunInput,
  type StewardOutcome,
  type Verdict,
  isRecord,
} from "./contracts.js";

export function garuda(input: RunInput): EvidenceBundle {
  return {
    protocol: "driftcourt/evidence/v1",
    runId: input.runId,
    desiredRevision: input.fixture.desiredRevision,
    observedRevision: input.fixture.observedRevision,
    differs: input.fixture.desiredRevision !== input.fixture.observedRevision,
  };
}

export function rudra(value: unknown): InvestigatorHandoff {
  const evidence = parseEvidence(value);
  return {
    protocol: "driftcourt/verdict/v1",
    runId: evidence.runId,
    evidence,
    verdict: classify(evidence),
  };
}

export function keshava(value: unknown): StewardOutcome {
  const handoff = parseInvestigatorHandoff(value);
  return parseStewardOutcome({
    protocol: "driftcourt/steward-outcome/v1",
    runId: handoff.runId,
    verdict: handoff.verdict,
    status: handoff.verdict === "NO_CHANGE" ? "NO_ACTION" : "BLOCKED",
    reason: handoff.verdict === "NO_CHANGE"
      ? "Fixture has no difference; Phase 1 performs no external work."
      : "A real finding requires later policy and owner decisions; Phase 1 does not edit repositories.",
  });
}

/** Phase 5 entry point for an approved typed task; the Phase 1 fixture adapter remains unchanged. */
export function runStewardTask(value: unknown, workflow: KeshavaWorkflow): Promise<KeshavaOutcome> {
  return workflow.run(value);
}

export function classify(evidence: EvidenceBundle): Verdict {
  return evidence.differs ? "NEEDS_HUMAN" : "NO_CHANGE";
}

function parseEvidence(value: unknown): EvidenceBundle {
  if (!isRecord(value) || value.protocol !== "driftcourt/evidence/v1" ||
      typeof value.runId !== "string" || value.runId.length === 0 || typeof value.desiredRevision !== "string" ||
      typeof value.observedRevision !== "string" || typeof value.differs !== "boolean") {
    throw new TypeError("GARUDA handoff did not match driftcourt/evidence/v1");
  }
  return value as unknown as EvidenceBundle;
}

function parseStewardOutcome(value: unknown): StewardOutcome {
  if (!isRecord(value) || value.protocol !== "driftcourt/steward-outcome/v1" ||
      typeof value.runId !== "string" || value.runId.length === 0 ||
      (value.verdict !== "NEEDS_HUMAN" && value.verdict !== "NO_CHANGE") ||
      (value.status !== "BLOCKED" && value.status !== "NO_ACTION") || typeof value.reason !== "string") {
    throw new TypeError("KESHAVA handoff did not match driftcourt/steward-outcome/v1");
  }
  if ((value.verdict === "NO_CHANGE") !== (value.status === "NO_ACTION")) {
    throw new TypeError("KESHAVA handoff status does not match verdict");
  }
  return value as unknown as StewardOutcome;
}

function parseInvestigatorHandoff(value: unknown): InvestigatorHandoff {
  if (!isRecord(value) || value.protocol !== "driftcourt/verdict/v1" ||
      typeof value.runId !== "string" || !isRecord(value.evidence) ||
      value.evidence.protocol !== "driftcourt/evidence/v1" ||
      typeof value.evidence.runId !== "string" || value.evidence.runId !== value.runId ||
      typeof value.evidence.desiredRevision !== "string" || typeof value.evidence.observedRevision !== "string" ||
      typeof value.evidence.differs !== "boolean" ||
      (value.verdict !== "NEEDS_HUMAN" && value.verdict !== "NO_CHANGE")) {
    throw new TypeError("RUDRA handoff did not match driftcourt/verdict/v1");
  }
  return value as unknown as InvestigatorHandoff;
}
