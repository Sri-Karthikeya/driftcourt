import { mkdir, readdir, readFile, writeFile, copyFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { createRedactor } from "./security.js";
import { HashChainEvidenceLog } from "./storage/observer-store.js";

export function runDirectory(dataDir: string, runId: string): string {
  if (!/^[A-Za-z0-9._-]+$/.test(runId) || runId.startsWith(".")) throw new Error("invalid run ID");
  return join(resolve(dataDir), "runs", runId);
}

export async function publicRunDirectory(dataDir: string, runId: string): Promise<string> {
  const meta = JSON.parse(await readFile(join(runDirectory(dataDir, runId), "run.json"), "utf8")) as { outputDir: string };
  return meta.outputDir;
}

export async function addNote(dataDir: string, runId: string, text: string): Promise<void> {
  await readFile(join(runDirectory(dataDir, runId), "run.json"));
  const log = new HashChainEvidenceLog(join(runDirectory(dataDir, runId), "notes.jsonl"));
  await log.append(runId, "human-note", { text: createRedactor()(text) }, new Date().toISOString());
}

export async function readNotes(privateRunDir: string): Promise<readonly string[]> {
  const raw = await readFile(join(privateRunDir, "notes.jsonl"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return raw.split("\n").filter(Boolean).map((line) => `Human note: ${(JSON.parse(line) as { data: { text: string } }).data.text}`);
}

/** Copies only the public report files, redacted and with the home path hidden. */
export async function exportEvidence(dataDir: string, runId: string, destination: string, verification: unknown): Promise<readonly string[]> {
  const source = await publicRunDirectory(dataDir, runId);
  const target = join(resolve(destination), runId);
  await mkdir(target, { recursive: true });
  const redact = createRedactor();
  const written: string[] = [];
  for (const name of await readdir(source)) {
    if (/^voice-(observer|investigator|steward)\.ogg$/.test(name)) await copyFile(join(source, name), join(target, name));
    else if (/^(events\.log|dawn-brief\.(md|html)|facts\.json|voice-(observer|investigator|steward)\.txt)$/.test(name)) {
      const text = await readFile(join(source, name), "utf8");
      await writeFile(join(target, name), redact(text).replaceAll(homedir(), "~"), "utf8");
    } else continue;
    written.push(name);
  }
  await writeFile(join(target, "verification.json"), JSON.stringify(verification, null, 2), "utf8");
  return [...written, "verification.json"];
}
