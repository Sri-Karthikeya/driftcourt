import { readdir, readFile, rename, truncate, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { KeshavaOutcome } from "./integrations/keshava.js";
import type { RunnerOptions } from "./runner.js";

/** Everything needed to continue a run after the process or host dies. Holds no secrets. */
export interface SessionState {
  readonly options: Omit<RunnerOptions, "signal" | "kubeClient" | "env" | "log" | "resume">;
  readonly runId: string;
  readonly startedAt: string;
  readonly pid: number;
  readonly heartbeatAt: string;
  readonly activeMs: number;
  readonly scanNumber: number;
  readonly status: "running" | "completed" | "once" | "signal" | "error";
  readonly gaps: readonly string[];
  readonly warnings: readonly string[];
  readonly stewardOutcomes: readonly KeshavaOutcome[];
}

const HEARTBEAT_STALE_MS = 60_000;

function sessionPath(dataDir: string, runId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId.startsWith(".")) throw new Error("invalid run ID");
  return join(resolve(dataDir), "runs", runId, "session.json");
}

/** Write then rename, so a power cut cannot leave a half-written file in place. */
export async function saveSession(dataDir: string, state: SessionState): Promise<void> {
  const path = sessionPath(dataDir, state.runId);
  await writeFile(`${path}.tmp`, JSON.stringify(state, null, 2), { mode: 0o600, flush: true });
  await rename(`${path}.tmp`, path);
}

export async function loadSession(dataDir: string, runId: string): Promise<SessionState> {
  const raw = await readFile(sessionPath(dataDir, runId), "utf8").catch(() => {
    throw new Error(`no saved session for run ${runId}`);
  });
  return JSON.parse(raw) as SessionState;
}

export function isAlive(state: SessionState): boolean {
  if (state.status !== "running" || Date.now() - Date.parse(state.heartbeatAt) > HEARTBEAT_STALE_MS) return false;
  try { process.kill(state.pid, 0); return true; } catch { return false; }
}

/** A power cut can leave half a line at the end of a log. Drops only that unfinished line. */
export async function trimTornLines(runDir: string): Promise<readonly string[]> {
  const trimmed: string[] = [];
  for (const name of await readdir(runDir)) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(runDir, name);
    const contents = await readFile(path);
    if (contents.length === 0 || contents[contents.length - 1] === 0x0a) continue;
    await truncate(path, contents.lastIndexOf(0x0a) + 1);
    trimmed.push(name);
  }
  return trimmed;
}
