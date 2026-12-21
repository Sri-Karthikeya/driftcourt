import { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { DurationState, RunSnapshot } from "./contracts.js";
import type { EvidenceBundle, InvestigatorHandoff, RunInput, StewardOutcome } from "./contracts.js";
import { createDurationState } from "./duration.js";

export type StepId = "observer" | "investigator" | "steward";
export type OperationState = "INTENDED" | "DONE";

export class OperationStore {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    this.#db = new DatabaseSync(path);
    this.#db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS run_snapshots (
        run_id TEXT PRIMARY KEY, snapshot_json TEXT NOT NULL, duration_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS operations (
        idempotency_key TEXT PRIMARY KEY,
        step_id TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('INTENDED','DONE')),
        attempt_count INTEGER NOT NULL DEFAULT 1,
        result_json TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    this.#db.prepare("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES(1,?)").run(new Date().toISOString());
  }

  schemaVersion(): number {
    const row = this.#db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number | null };
    return row.version ?? 0;
  }

  saveSnapshot(snapshot: RunSnapshot, duration: DurationState): void {
    const existing = this.#db.prepare("SELECT snapshot_json FROM run_snapshots WHERE run_id = ?").get(snapshot.runId) as { snapshot_json: string } | undefined;
    const encoded = JSON.stringify(snapshot);
    if (existing && existing.snapshot_json !== encoded) throw new Error(`run snapshot is immutable: ${snapshot.runId}`);
    this.#db.prepare(`INSERT INTO run_snapshots(run_id,snapshot_json,duration_json) VALUES(?,?,?)
      ON CONFLICT(run_id) DO UPDATE SET duration_json=excluded.duration_json`).run(snapshot.runId, encoded, JSON.stringify(duration));
  }

  loadSnapshot(runId: string): { snapshot: RunSnapshot; duration: DurationState } | undefined {
    const row = this.#db.prepare("SELECT snapshot_json,duration_json FROM run_snapshots WHERE run_id=?").get(runId) as { snapshot_json: string; duration_json: string } | undefined;
    return row ? { snapshot: JSON.parse(row.snapshot_json) as RunSnapshot, duration: JSON.parse(row.duration_json) as DurationState } : undefined;
  }

  saveDuration(runId: string, duration: DurationState): void {
    const result = this.#db.prepare("UPDATE run_snapshots SET duration_json=? WHERE run_id=?").run(JSON.stringify(duration), runId);
    if (Number(result.changes) !== 1) throw new Error(`run snapshot missing: ${runId}`);
  }

  begin(idempotencyKey: string, stepId: StepId, requestHash: string, now: string): OperationState {
    const existing = this.#db.prepare("SELECT step_id,request_hash,state FROM operations WHERE idempotency_key=?").get(idempotencyKey) as
      { step_id: string; request_hash: string; state: OperationState } | undefined;
    if (existing) {
      if (existing.step_id !== stepId || existing.request_hash !== requestHash) throw new Error(`idempotency key conflict: ${idempotencyKey}`);
      this.#db.prepare("UPDATE operations SET attempt_count=attempt_count+1,updated_at=? WHERE idempotency_key=?").run(now, idempotencyKey);
      return existing.state;
    }
    this.#db.prepare("INSERT INTO operations(idempotency_key,step_id,request_hash,state,attempt_count,result_json,created_at,updated_at) VALUES(?,?,?,'INTENDED',1,NULL,?,?)").run(idempotencyKey, stepId, requestHash, now, now);
    return "INTENDED";
  }

  complete(idempotencyKey: string, requestHash: string, result: unknown, now: string): void {
    const update = this.#db.prepare("UPDATE operations SET state='DONE',result_json=?,updated_at=? WHERE idempotency_key=? AND request_hash=?").run(JSON.stringify(result), now, idempotencyKey, requestHash);
    if (Number(update.changes) !== 1) throw new Error(`cannot complete unknown or mismatched operation: ${idempotencyKey}`);
  }

  operationResult(idempotencyKey: string): unknown {
    const row = this.#db.prepare("SELECT state,result_json FROM operations WHERE idempotency_key=?").get(idempotencyKey) as { state: OperationState; result_json: string | null } | undefined;
    if (!row || row.state !== "DONE" || row.result_json === null) throw new Error(`operation has no committed result: ${idempotencyKey}`);
    return JSON.parse(row.result_json) as unknown;
  }

  operations(runId: string): readonly { stepId: StepId; state: OperationState; result: unknown; attemptCount: number }[] {
    const rows = this.#db.prepare("SELECT step_id,state,result_json,attempt_count FROM operations WHERE idempotency_key LIKE ? ORDER BY created_at,idempotency_key").all(`${runId}:%`) as
      { step_id: StepId; state: OperationState; result_json: string | null; attempt_count: number }[];
    return rows.map((row) => ({ stepId: row.step_id, state: row.state, result: row.result_json ? JSON.parse(row.result_json) as unknown : null, attemptCount: row.attempt_count }));
  }

  close(): void { this.#db.close(); }
}

export function operationPayloadHash(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "undefined";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value).filter(([key]) => key !== "callId").sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
}

export type AgentStepOutput = EvidenceBundle | InvestigatorHandoff | StewardOutcome;
export type AgentStepInput = RunInput | EvidenceBundle | InvestigatorHandoff;

export function freshDuration(snapshot: RunSnapshot, nowMs: number): DurationState {
  return createDurationState(snapshot, nowMs);
}
