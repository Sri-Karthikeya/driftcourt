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
  return {
    protocol: "driftcourt/steward-outcome/v1",
    runId: handoff.runId,
    verdict: handoff.verdict,
    status: handoff.verdict === "NO_CHANGE" ? "NO_ACTION" : "BLOCKED",
    reason: handoff.verdict === "NO_CHANGE"
      ? "Fixture has no difference; Phase 1 performs no external work."
      : "A real finding requires later policy and owner decisions; Phase 1 does not edit repositories.",
  };
}

export function classify(evidence: EvidenceBundle): Verdict {
  return evidence.differs ? "NEEDS_HUMAN" : "NO_CHANGE";
}

function parseEvidence(value: unknown): EvidenceBundle {
  if (!isRecord(value) || value.protocol !== "driftcourt/evidence/v1" ||
      typeof value.runId !== "string" || typeof value.desiredRevision !== "string" ||
      typeof value.observedRevision !== "string" || typeof value.differs !== "boolean") {
    throw new TypeError("GARUDA handoff did not match driftcourt/evidence/v1");
  }
  return value as unknown as EvidenceBundle;
}

function parseInvestigatorHandoff(value: unknown): InvestigatorHandoff {
  if (!isRecord(value) || value.protocol !== "driftcourt/verdict/v1" ||
      typeof value.runId !== "string" || !isRecord(value.evidence) ||
      value.evidence.protocol !== "driftcourt/evidence/v1" ||
      (value.verdict !== "NEEDS_HUMAN" && value.verdict !== "NO_CHANGE")) {
    throw new TypeError("RUDRA handoff did not match driftcourt/verdict/v1");
  }
  return value as unknown as InvestigatorHandoff;
}
