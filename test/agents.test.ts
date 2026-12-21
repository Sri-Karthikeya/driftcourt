import assert from "node:assert/strict";
import test from "node:test";
import { garuda, keshava, rudra } from "../src/agents.js";
import { parseDuration } from "../src/duration.js";
import { createDurationState, checkpointDuration, resumeDuration } from "../src/duration.js";
import { createSnapshot } from "../src/snapshot.js";

test("GARUDA → RUDRA → KESHAVA uses validated versioned typed payloads", () => {
  const evidence = garuda({ runId: "local-run", fixture: { desiredRevision: "git-a", observedRevision: "live-b" } });
  assert.equal(evidence.differs, true);
  const verdict = rudra(evidence);
  assert.equal(verdict.verdict, "NEEDS_HUMAN");
  const outcome = keshava(verdict);
  assert.equal(outcome.status, "BLOCKED");
  assert.equal(outcome.runId, "local-run");
  assert.throws(() => rudra({ protocol: "wrong" }), /GARUDA handoff/);
  assert.throws(() => keshava({ ...verdict, evidence: { ...evidence, runId: "other-run" } }), /RUDRA handoff/);
  assert.throws(() => rudra({ ...evidence, differs: "yes" }), /GARUDA handoff/);
});

test("duration parser accepts finite positive values and rejects malformed, zero, infinity and overflow", () => {
  assert.equal(parseDuration("1.5h"), 5_400_000);
  assert.equal(parseDuration("250ms"), 250);
  for (const invalid of ["0s", "-1m", "4", "Infinityh", "1e8h", "999999999999999999999999d"]) {
    assert.throws(() => parseDuration(invalid));
  }
});

test("finite active time pauses across downtime; continuous duration stays unbounded", () => {
  const finite = createSnapshot({ runId: "finite", duration: { kind: "finite", durationMs: 10_000 }, createdAt: new Date(0).toISOString() });
  let state = createDurationState(finite, 1_000);
  state = checkpointDuration(state, 2_000);
  assert.equal(state.remainingActiveMs, 9_000);
  state = resumeDuration(state, 12_000);
  assert.equal(state.remainingActiveMs, 9_000);
  assert.equal(state.totalObservedDowntimeMs, 10_000);

  const continuous = createSnapshot({ runId: "continuous", duration: { kind: "continuous" }, createdAt: new Date(0).toISOString() });
  assert.equal(createDurationState(continuous, 1).remainingActiveMs, null);
});
