import { chmodSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type StewardLedgerState = "INTENDED" | "CODING" | "VALIDATING" | "PUBLISHING" | "PR_PENDING" | "DONE" | "NEEDS_HUMAN" | "UNKNOWN";

export interface StewardLedgerIntent {
  readonly taskId: string;
  readonly idempotencyKey: string;
  readonly requestHash: string;
  readonly sessionId: string;
  readonly promptHash: string;
  readonly worktreePath: string;
  readonly state: StewardLedgerState;
  readonly attempts: number;
  readonly outcome?: unknown;
  readonly updatedAt: string;
}

export type BeginStewardIntentResult =
  | Readonly<{ status: "created"; record: StewardLedgerIntent }>
  | Readonly<{ status: "existing"; record: StewardLedgerIntent }>
  | Readonly<{ status: "conflict" }>;

/** Private durable intent/outcome journal for KESHAVA task recovery. */
export class StewardLedger {
  readonly #db: DatabaseSync;

  constructor(path: string) {
    if (!isAbsolute(path)) throw new TypeError("steward ledger path must be absolute");
    const target = resolve(path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    chmodSync(dirname(target), 0o700);
    this.#db = new DatabaseSync(target);
    chmodSync(target, 0o600);
    this.#db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    this.#db.exec(`CREATE TABLE IF NOT EXISTS steward_tasks(
      task_id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      session_id TEXT NOT NULL,
      prompt_hash TEXT NOT NULL,
      worktree_path TEXT NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      outcome_json TEXT,
      updated_at TEXT NOT NULL
    )`);
  }

  begin(input: Omit<StewardLedgerIntent, "state" | "attempts" | "outcome">): BeginStewardIntentResult {
    const existing = this.get(input.taskId);
    if (existing) {
      return existing.requestHash === input.requestHash && existing.idempotencyKey === input.idempotencyKey
        ? { status: "existing", record: existing }
        : { status: "conflict" };
    }
    try {
      this.#db.prepare(`INSERT INTO steward_tasks(task_id,idempotency_key,request_hash,session_id,prompt_hash,worktree_path,state,attempts,outcome_json,updated_at)
        VALUES(?,?,?,?,?,?,'INTENDED',0,NULL,?)`).run(input.taskId, input.idempotencyKey, input.requestHash, input.sessionId, input.promptHash, input.worktreePath, input.updatedAt);
      return { status: "created", record: { ...input, state: "INTENDED", attempts: 0 } };
    } catch {
      const raced = this.get(input.taskId);
      if (raced) return raced.requestHash === input.requestHash && raced.idempotencyKey === input.idempotencyKey
        ? { status: "existing", record: raced }
        : { status: "conflict" };
      return { status: "conflict" };
    }
  }

  get(taskId: string): StewardLedgerIntent | undefined {
    const row = this.#db.prepare("SELECT * FROM steward_tasks WHERE task_id=?").get(taskId) as Record<string, unknown> | undefined;
    if (!row) return undefined;
    const result: StewardLedgerIntent = {
      taskId: String(row.task_id), idempotencyKey: String(row.idempotency_key), requestHash: String(row.request_hash),
      sessionId: String(row.session_id), promptHash: String(row.prompt_hash), worktreePath: String(row.worktree_path),
      state: row.state as StewardLedgerState, attempts: Number(row.attempts), updatedAt: String(row.updated_at),
      ...(typeof row.outcome_json === "string" ? { outcome: JSON.parse(row.outcome_json) as unknown } : {}),
    };
    return result;
  }

  update(taskId: string, state: StewardLedgerState, updatedAt: string, outcome?: unknown, incrementAttempts = false, promptHash?: string): void {
    const result = this.#db.prepare(`UPDATE steward_tasks SET state=?,updated_at=?,
      outcome_json=CASE WHEN ? THEN ? ELSE outcome_json END,
      attempts=attempts+?,prompt_hash=COALESCE(?,prompt_hash) WHERE task_id=?`).run(state, updatedAt, outcome !== undefined ? 1 : 0, outcome === undefined ? null : JSON.stringify(outcome), incrementAttempts ? 1 : 0, promptHash ?? null, taskId);
    if (Number(result.changes) !== 1) throw new Error("steward task ledger intent is missing");
  }

  close(): void { this.#db.close(); }
}
