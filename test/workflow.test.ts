import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OperationStore } from "../src/store.js";
import { createSnapshot } from "../src/snapshot.js";
import { runDurableWorkflow } from "../src/workflow.js";

test("real installed Omega 1.8.3 executes three ordered steps and resumes a completed run without repeating effects", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "driftcourt-omega-"));
  const store = new OperationStore(join(dataDir, "private", "state.sqlite"));
  try {
    const input = { runId: "workflow-test", fixture: { desiredRevision: "a", observedRevision: "b" } };
    const snapshot = createSnapshot({ runId: input.runId, createdAt: "2026-01-01T00:00:00.000Z", duration: { kind: "finite", durationMs: 60_000 }, names: { observer: "Scout", investigator: "Analyst", steward: "Guide" } });
    await assert.rejects(
      runDurableWorkflow(input, { ...snapshot, runId: "different-run" }, { dataDir, store, now: () => 100_000 }),
      /run ID mismatch/,
    );
    const first = await runDurableWorkflow(input, snapshot, { dataDir, store, now: () => 100_000 });
    const second = await runDurableWorkflow(input, snapshot, { dataDir, store, now: () => 100_500 });
    assert.deepEqual(first.stepIds, ["observer", "investigator", "steward"]);
    assert.deepEqual(second.stepIds, ["observer", "investigator", "steward"]);
    assert.equal(first.omegaRunId, second.omegaRunId);
    assert.deepEqual(second.snapshot.names, { observer: "Scout", investigator: "Analyst", steward: "Guide" });
    assert.deepEqual(store.loadSnapshot(input.runId)?.snapshot.names, { observer: "Scout", investigator: "Analyst", steward: "Guide" });
    assert.equal((second.output as { status: string }).status, "BLOCKED");
    assert.deepEqual(store.operations(input.runId).map((row) => row.state), ["DONE", "DONE", "DONE"]);
    assert.deepEqual(store.operations(input.runId).map((row) => row.stepId), ["observer", "investigator", "steward"]);
    assert.deepEqual(store.operations(input.runId).map((row) => row.attemptCount), [1, 1, 1]);
  } finally {
    store.close();
    await rm(dataDir, { recursive: true, force: true });
  }
});
