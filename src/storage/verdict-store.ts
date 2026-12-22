import { chmodSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { InvestigatorVerdict } from "../agents/investigator.js";

export interface StoredVerdictRecord {
  readonly verdict: InvestigatorVerdict;
  readonly created: boolean;
}
export class VerdictStore {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    if (!isAbsolute(path)) throw new TypeError("verdict database path must be absolute");
    const target = resolve(path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    chmodSync(dirname(target), 0o700);
    this.#db = new DatabaseSync(target);
    chmodSync(target, 0o600);
    this.#db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;");
    this.#db.exec(`CREATE TABLE IF NOT EXISTS verdicts(
      finding_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      run_id TEXT NOT NULL,
      created_at TEXT NOT NULL,
      record_json TEXT NOT NULL,
      PRIMARY KEY(finding_id,version)
    ); CREATE INDEX IF NOT EXISTS verdicts_run_time ON verdicts(run_id,created_at);`);
  }
  get(findingId: string, version: number): InvestigatorVerdict | undefined {
    const row = this.#db.prepare("SELECT record_json FROM verdicts WHERE finding_id=? AND version=?").get(findingId, version) as { record_json: string } | undefined;
    return row ? JSON.parse(row.record_json) as InvestigatorVerdict : undefined;
  }
  record(verdict: InvestigatorVerdict): StoredVerdictRecord {
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const existing = this.get(verdict.findingId, verdict.version);
      if (existing) {
        this.#db.exec("COMMIT");
        return { verdict: existing, created: false };
      }
      this.#db.prepare("INSERT INTO verdicts(finding_id,version,run_id,created_at,record_json) VALUES(?,?,?,?,?)").run(verdict.findingId, verdict.version, verdict.runId, verdict.createdAt, JSON.stringify(verdict));
      this.#db.exec("COMMIT");
      return { verdict, created: true };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }
  all(): readonly InvestigatorVerdict[] {
    const rows = this.#db.prepare("SELECT record_json FROM verdicts ORDER BY created_at,finding_id,version").all() as { record_json: string }[];
    return rows.map((row) => JSON.parse(row.record_json) as InvestigatorVerdict);
  }
  close(): void { this.#db.close(); }
}
