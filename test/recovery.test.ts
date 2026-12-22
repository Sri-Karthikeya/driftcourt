import assert from "node:assert/strict";
import test from "node:test";
import { spawn } from "node:child_process";
import { mkdtemp, rm, access } from "node:fs/promises";
import { constants } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OperationStore } from "../src/store.js";
import { FileWorkflowRunStore } from "@future-agi/omega-core";

test("SIGKILL after SQLite DONE but before Omega completion reuses the stored result", { timeout: 30_000 }, async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "driftcourt-done-window-"));
  const marker = join(dataDir, "done.marker");
  const runId = "done-before-omega";
  const env = { ...process.env, DRIFTCOURT_DATA_DIR: dataDir, DRIFTCOURT_RUN_ID: runId, DRIFTCOURT_CRASH_AFTER_DONE_AT: "observer", DRIFTCOURT_CRASH_MARKER: marker };
  const child = spawn(process.execPath, [join(process.cwd(), "dist/test/fixture-worker.js")], { env, stdio: "ignore" });
  try {
    await waitForFile(marker, child);
    child.kill("SIGKILL");
    const killed = await new Promise<{ signal: NodeJS.Signals | null }>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (_code, signal) => resolve({ signal }));
    });
    assert.equal(killed.signal, "SIGKILL");
    const before = new OperationStore(join(dataDir, "state.sqlite"));
    try {
      const row = before.operations(runId).find((item) => item.stepId === "observer");
      assert.equal(row?.state, "DONE");
      assert.equal(row?.attemptCount, 1);
    } finally { before.close(); }
    const restarted = spawn(process.execPath, [join(process.cwd(), "dist/test/fixture-worker.js")], {
      env: { ...env, DRIFTCOURT_CRASH_AFTER_DONE_AT: "" }, stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    restarted.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
    restarted.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const exit = await new Promise<{ code: number | null }>((resolve, reject) => {
      restarted.once("error", reject);
      restarted.once("close", (code) => resolve({ code }));
    });
    assert.equal(exit.code, 0, stderr);
    assert.equal(JSON.parse(stdout.trim()).runId, runId);
    const after = new OperationStore(join(dataDir, "state.sqlite"));
    try {
      assert.equal(after.operations(runId).find((item) => item.stepId === "observer")?.attemptCount, 2, "the DONE row is looked up again, but its stored result must be returned");
      assert.ok(after.operations(runId).every((item) => item.state === "DONE"));
      assert.deepEqual(after.operations(runId).find((item) => item.stepId === "observer")?.result, {
        protocol: "driftcourt/evidence/v1", runId, desiredRevision: "local-desired", observedRevision: "local-observed", differs: true,
      });
    } finally { after.close(); }
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await rm(dataDir, { recursive: true, force: true });
  }
});

test("SIGKILL during each real Omega agent step restores the same run and reconciles its in-flight outbox row", { timeout: 60_000 }, async (t) => {
  for (const step of ["observer", "investigator", "steward"] as const) {
    await t.test(`kill/restart during ${step}`, { timeout: 20_000 }, async () => {
      const dataDir = await mkdtemp(join(tmpdir(), `driftcourt-kill-${step}-`));
      const marker = join(dataDir, "entered.marker");
      const runId = `kill-${step}`;
      const env = { ...process.env, DRIFTCOURT_DATA_DIR: dataDir, DRIFTCOURT_RUN_ID: runId, DRIFTCOURT_CRASH_AT: step, DRIFTCOURT_CRASH_MARKER: marker };
      const child = spawn(process.execPath, [join(process.cwd(), "dist/test/fixture-worker.js")], { env, stdio: "ignore" });
      try {
        await waitForFile(marker, child);
        child.kill("SIGKILL");
        const killed = await new Promise<{ signal: NodeJS.Signals | null }>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (_code, signal) => resolve({ signal }));
        });
        assert.equal(killed.signal, "SIGKILL");

        const omegaStore = new FileWorkflowRunStore(join(dataDir, "omega-runs.json"));
        const savedOmegaRun = (await omegaStore.listByThread(runId)).at(-1);
        const restarted = spawn(process.execPath, [join(process.cwd(), "dist/test/fixture-worker.js")], {
          env: { ...env, DRIFTCOURT_CRASH_AT: "" }, stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        restarted.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString(); });
        restarted.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
        const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
          restarted.once("error", reject);
          restarted.once("close", (code, signal) => resolve({ code, signal }));
        });
        assert.equal(exit.code, 0, stderr);
        const result = JSON.parse(stdout.trim()) as {
          runId: string;
          omegaRunId: string;
          stepIds: string[];
          output: { status: string };
          duration: { remainingActiveMs: number | null; totalObservedDowntimeMs: number; downtimeEstimateIsConservative: true };
        };
        assert.equal(result.runId, runId);
        assert.ok(result.omegaRunId.length > 0);
        if (step !== "observer") {
          assert.ok(savedOmegaRun, "pre-crash Omega run record must be persisted after the first completed Omega step");
          assert.equal(result.omegaRunId, savedOmegaRun.id, "restart must restore the same Omega run identity");
        } else {
          assert.ok(result.omegaRunId.length > 0);
        }
        assert.deepEqual(result.stepIds, ["observer", "investigator", "steward"]);
        assert.equal(result.output.status, "BLOCKED");
        assert.ok(result.duration.remainingActiveMs !== null && result.duration.remainingActiveMs > 0);
        assert.ok(result.duration.totalObservedDowntimeMs > 0);
        assert.equal(result.duration.downtimeEstimateIsConservative, true);
        const store = new OperationStore(join(dataDir, "state.sqlite"));
        try {
          const loaded = store.loadSnapshot(runId);
          assert.equal(loaded?.snapshot.runId, runId);
          assert.deepEqual(loaded?.snapshot.names, { observer: "GARUDA", investigator: "RUDRA", steward: "KESHAVA" });
          assert.equal(loaded?.snapshot.duration.kind, "finite");
          const rows = store.operations(runId);
          assert.equal(rows.length, 3);
          assert.ok(rows.every((row) => row.state === "DONE"));
          assert.equal(rows.find((row) => row.stepId === step)?.state, "DONE");
          for (const row of rows) {
            assert.equal(row.attemptCount, row.stepId === step ? 2 : 1, `${row.stepId} should replay only if it was killed in flight`);
          }
        } finally {
          store.close();
        }
      } finally {
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        await rm(dataDir, { recursive: true, force: true });
      }
    });
  }
});

async function waitForFile(path: string, child: ReturnType<typeof spawn>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    try {
      await access(path, constants.F_OK);
      return;
    } catch {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`worker exited before crash marker (code=${child.exitCode}, signal=${child.signalCode})`);
      await delay(20);
    }
  }
  child.kill("SIGKILL");
  throw new Error("timed out waiting for in-flight step marker");
}
