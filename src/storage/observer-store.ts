import { createHash, randomUUID } from "node:crypto";
import { appendFile, chmod, readFile } from "node:fs/promises";
import { chmodSync, mkdirSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type ObservationStatus = "CLEAN" | "DRIFT" | "PARTIAL" | "UNAVAILABLE";
export interface ObservationRecord {
  readonly runId: string;
  readonly observedAt: string;
  readonly status: ObservationStatus;
  readonly clusterId?: string;
  readonly commitSha?: string;
  readonly resourceCount: number;
  readonly reason?: string;
  readonly warnings: readonly string[];
  readonly health?: Readonly<{ status: "UP" | "DOWN" | "UNKNOWN"; latencyMs?: number; reason?: string }>;
  readonly workloadMetrics?: Readonly<{ podCount: number; restartCount: number; autoscalers: readonly Readonly<{ name: string; targetName: string; currentReplicas?: number; desiredReplicas?: number }>[] }>;
}
export interface FindingCandidate {
  readonly identityKey: string;
  readonly findingId: string;
  readonly runId: string;
  readonly observedAt: string;
  readonly clusterId: string;
  readonly kind: string;
  readonly namespace: string;
  readonly name: string;
  readonly fieldPath: string;
  readonly changeClass: "FIELD" | "MISSING_LIVE" | "UNMANAGED_LIVE";
  readonly manifestFile?: string;
  readonly desiredHash: string;
  readonly liveHash: string;
  readonly policyHints?: Readonly<{ secretLikeValue?: boolean }>;
  readonly desiredRedacted?: unknown;
  readonly liveRedacted?: unknown;
  readonly managedFields: readonly Readonly<{ manager: string; operation: string; time?: string; subresource?: string }>[];
  readonly changeReason?: string;
  readonly ownershipMatches: readonly unknown[];
  readonly humanActor: "UNKNOWN";
  readonly git: Readonly<{ commitSha: string; recentCommits: readonly Readonly<{ sha: string; subject: string }>[] }>;
  readonly health: Readonly<{ status: "UP" | "DOWN" | "UNKNOWN"; latencyMs?: number }>;
  readonly policyResults: readonly unknown[];
}
export interface StoredFinding extends FindingCandidate {
  readonly version: number;
  readonly occurrences: number;
  readonly firstSeenAt: string;
  readonly lastSeenAt: string;
  readonly previousFindingId?: string;
}
export interface RecordedScan { readonly observation: ObservationRecord; readonly findings: readonly StoredFinding[] }

export class ObservationStore {
  readonly #db: DatabaseSync;
  constructor(path: string) {
    if (!isAbsolute(path)) throw new TypeError("observer database path must be absolute");
    const target = resolve(path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    chmodSync(dirname(target), 0o700);
    this.#db = new DatabaseSync(target);
    chmodSync(target, 0o600);
    this.#db.exec("PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS observer_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS observations(id TEXT PRIMARY KEY, run_id TEXT NOT NULL, observed_at TEXT NOT NULL, status TEXT NOT NULL, record_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS observations_run_time ON observations(run_id, observed_at);
      CREATE TABLE IF NOT EXISTS finding_state(identity_key TEXT PRIMARY KEY, finding_id TEXT NOT NULL, version INTEGER NOT NULL, occurrences INTEGER NOT NULL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS observer_watch_sessions(run_id TEXT PRIMARY KEY, active INTEGER NOT NULL, started_at TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS finding_history(finding_id TEXT PRIMARY KEY, identity_key TEXT NOT NULL, version INTEGER NOT NULL, occurrences INTEGER NOT NULL, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL, previous_finding_id TEXT, record_json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS finding_history_run_time ON finding_history(last_seen_at);
    `);
    this.#db.prepare("INSERT OR IGNORE INTO observer_migrations(version,applied_at) VALUES(1,?)").run(new Date().toISOString());
  }

  recordScan(observation: ObservationRecord, candidates: readonly FindingCandidate[]): RecordedScan {
    const scanId = randomUUID();
    const stored: StoredFinding[] = [];
    this.#db.exec("BEGIN IMMEDIATE");
    try {
      const stateQuery = this.#db.prepare("SELECT finding_id,version,occurrences,first_seen_at,last_seen_at FROM finding_state WHERE identity_key=?");
      const updateState = this.#db.prepare("UPDATE finding_state SET finding_id=?,version=?,occurrences=?,last_seen_at=? WHERE identity_key=?");
      const insertState = this.#db.prepare("INSERT INTO finding_state(identity_key,finding_id,version,occurrences,first_seen_at,last_seen_at) VALUES(?,?,?,?,?,?)");
      const upsertHistory = this.#db.prepare(`INSERT INTO finding_history(finding_id,identity_key,version,occurrences,first_seen_at,last_seen_at,previous_finding_id,record_json)
        VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(finding_id) DO UPDATE SET occurrences=excluded.occurrences,last_seen_at=excluded.last_seen_at,record_json=excluded.record_json`);
      for (const candidate of dedupeCandidates(candidates)) {
        const current = stateQuery.get(candidate.identityKey) as { finding_id: string; version: number; occurrences: number; first_seen_at: string; last_seen_at: string } | undefined;
        const same = current?.finding_id === candidate.findingId;
        const priorRow = same ? this.#db.prepare("SELECT record_json FROM finding_history WHERE finding_id=?").get(candidate.findingId) as { record_json: string } | undefined : undefined;
        const priorFinding = priorRow ? JSON.parse(priorRow.record_json) as StoredFinding : undefined;
        const previousFindingId = same ? priorFinding?.previousFindingId : current?.finding_id;
        const firstSeenAt = same ? current.first_seen_at : candidate.observedAt;
        const version = same ? current.version : (current?.version ?? 0) + 1;
        const occurrences = same ? current.occurrences + 1 : 1;
        const finding: StoredFinding = {
          ...candidate, version, occurrences, firstSeenAt, lastSeenAt: candidate.observedAt,
          ...(previousFindingId ? { previousFindingId } : {}),
        };
        if (current) updateState.run(candidate.findingId, version, occurrences, candidate.observedAt, candidate.identityKey);
        else insertState.run(candidate.identityKey, candidate.findingId, version, occurrences, firstSeenAt, candidate.observedAt);
        upsertHistory.run(candidate.findingId, candidate.identityKey, version, occurrences, firstSeenAt, candidate.observedAt, finding.previousFindingId ?? null, JSON.stringify(finding));
        stored.push(finding);
      }
      this.#db.prepare("INSERT INTO observations(id,run_id,observed_at,status,record_json) VALUES(?,?,?,?,?)").run(scanId, observation.runId, observation.observedAt, observation.status, JSON.stringify({ ...observation, findings: stored }));
      this.#db.exec("COMMIT");
      return { observation, findings: stored };
    } catch (error) {
      this.#db.exec("ROLLBACK");
      throw error;
    }
  }

  observations(runId: string): readonly ObservationRecord[] {
    const rows = this.#db.prepare("SELECT record_json FROM observations WHERE run_id=? ORDER BY observed_at,id").all(runId) as { record_json: string }[];
    return rows.map((row) => JSON.parse(row.record_json) as ObservationRecord);
  }
  findings(): readonly StoredFinding[] {
    const rows = this.#db.prepare("SELECT record_json FROM finding_history ORDER BY last_seen_at,finding_id").all() as { record_json: string }[];
    return rows.map((row) => JSON.parse(row.record_json) as StoredFinding);
  }
  beginWatch(runId: string, startedAt: string): boolean {
    const existing = this.#db.prepare("SELECT active FROM observer_watch_sessions WHERE run_id=?").get(runId) as { active: number } | undefined;
    this.#db.prepare(`INSERT INTO observer_watch_sessions(run_id,active,started_at) VALUES(?,1,?)
      ON CONFLICT(run_id) DO UPDATE SET active=1,started_at=excluded.started_at`).run(runId, startedAt);
    return existing?.active === 1;
  }
  endWatch(runId: string): void { this.#db.prepare("UPDATE observer_watch_sessions SET active=0 WHERE run_id=?").run(runId); }
  schemaVersion(): number {
    const row = this.#db.prepare("SELECT MAX(version) AS version FROM observer_migrations").get() as { version: number | null };
    return row.version ?? 0;
  }
  close(): void { this.#db.close(); }
}

export interface EvidenceEntry {
  readonly seq: number;
  readonly ts: string;
  readonly runId: string;
  readonly agent: "observer" | "investigator";
  readonly kind: string;
  readonly data: unknown;
  readonly prevHash: string | null;
  readonly hash: string;
}
export class HashChainEvidenceLog {
  readonly #path: string;
  readonly #agent: EvidenceEntry["agent"];
  #tail: Promise<void> = Promise.resolve();
  constructor(path: string, agent: EvidenceEntry["agent"] = "observer") {
    this.#agent = agent;
    if (!isAbsolute(path)) throw new TypeError("evidence log path must be absolute");
    this.#path = resolve(path);
    mkdirSync(dirname(this.#path), { recursive: true, mode: 0o700 });
    chmodSync(dirname(this.#path), 0o700);
  }
  append(runId: string, kind: string, data: unknown, ts: string): Promise<EvidenceEntry> {
    const pending = this.#tail.then(() => this.#appendOnce(runId, kind, data, ts));
    this.#tail = pending.then(() => undefined, () => undefined);
    return pending;
  }
  async #appendOnce(runId: string, kind: string, data: unknown, ts: string): Promise<EvidenceEntry> {
    const verification = await this.verify();
    if (!verification.valid) throw new Error(`evidence log integrity failure: ${verification.error ?? "unknown corruption"}`);
    const contents = await readFile(this.#path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
    const previous = contents.trimEnd().split("\n").filter(Boolean).at(-1);
    let seq = 1;
    let prevHash: string | null = null;
    if (previous) {
      const last: unknown = JSON.parse(previous);
      if (!isEvidenceEntry(last)) throw new Error("evidence log has an invalid final record");
      seq = last.seq + 1;
      prevHash = last.hash;
    }
    // Hash exactly what is written: Date and undefined values change in JSON.
    const body = { seq, ts, runId, agent: this.#agent, kind, data: JSON.parse(JSON.stringify(data ?? null)) as unknown, prevHash };
    const entry: EvidenceEntry = { ...body, hash: hashEvidence(body) };
    await appendFile(this.#path, `${JSON.stringify(entry)}\n`, { encoding: "utf8", mode: 0o600 });
    await chmod(this.#path, 0o600);
    return entry;
  }
  async verify(): Promise<{ readonly valid: boolean; readonly count: number; readonly error?: string }> {
    const contents = await readFile(this.#path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
    let previous: string | null = null;
    let expectedSeq = 1;
    for (const [index, line] of contents.split("\n").entries()) {
      if (!line) continue;
      let entry: unknown;
      try { entry = JSON.parse(line); } catch { return { valid: false, count: index, error: `invalid JSON at line ${index + 1}` }; }
      if (!isEvidenceEntry(entry) || entry.seq !== expectedSeq || entry.prevHash !== previous || entry.hash !== hashEvidence({ seq: entry.seq, ts: entry.ts, runId: entry.runId, agent: entry.agent, kind: entry.kind, data: entry.data, prevHash: entry.prevHash })) {
        return { valid: false, count: index, error: `hash chain mismatch at line ${index + 1}` };
      }
      previous = entry.hash;
      expectedSeq += 1;
    }
    return { valid: true, count: expectedSeq - 1 };
  }
}
function dedupeCandidates(candidates: readonly FindingCandidate[]): FindingCandidate[] {
  const unique = new Map<string, FindingCandidate>();
  for (const candidate of candidates) unique.set(candidate.identityKey, candidate);
  return [...unique.values()];
}
function hashEvidence(value: unknown): string { return createHash("sha256").update(stableJson(value)).digest("hex"); }
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${stableJson(entry)}`).join(",")}}`;
}
function isEvidenceEntry(value: unknown): value is EvidenceEntry {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return Number.isSafeInteger(entry.seq) && typeof entry.ts === "string" && typeof entry.runId === "string" && (entry.agent === "observer" || entry.agent === "investigator") && typeof entry.kind === "string" && (typeof entry.prevHash === "string" || entry.prevHash === null) && typeof entry.hash === "string";
}
