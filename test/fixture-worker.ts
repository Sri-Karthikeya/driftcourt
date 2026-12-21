import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { OperationStore } from "../src/store.js";
import { createSnapshot } from "../src/snapshot.js";
import { runDurableWorkflow } from "../src/workflow.js";

const dataDir = process.env.DRIFTCOURT_DATA_DIR;
const runId = process.env.DRIFTCOURT_RUN_ID;
const crashAt = process.env.DRIFTCOURT_CRASH_AT as "observer" | "investigator" | "steward" | undefined;
const crashAfterDoneAt = process.env.DRIFTCOURT_CRASH_AFTER_DONE_AT as "observer" | "investigator" | "steward" | undefined;
const crashMarker = process.env.DRIFTCOURT_CRASH_MARKER;
if (!dataDir || !runId) throw new Error("worker requires local data dir and run ID");
await mkdir(dataDir, { recursive: true, mode: 0o700 });
const store = new OperationStore(join(dataDir, "state.sqlite"));
try {
  const input = { runId, fixture: { desiredRevision: "local-desired", observedRevision: "local-observed" } };
  const snapshot = createSnapshot({ runId, createdAt: "2026-01-01T00:00:00.000Z", duration: { kind: "finite", durationMs: 60_000 } });
  const result = await runDurableWorkflow(input, snapshot, {
    dataDir,
    store,
    ...(crashAt ? { crashAt } : {}),
    ...(crashAfterDoneAt ? { crashAfterDoneAt } : {}),
    ...(crashMarker ? { crashMarker } : {}),
  });
  console.log(JSON.stringify({ runId: result.runId, omegaRunId: result.omegaRunId, stepIds: result.stepIds, output: result.output, duration: result.duration }));
} finally {
  store.close();
}
