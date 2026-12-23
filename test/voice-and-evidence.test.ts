import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { addNote, readNotes, runDirectory } from "../src/evidence-tools.js";
import { createTestBriefForChannelTest } from "../src/runner.js";
import { trimTornLines } from "../src/session.js";

const agents = { observer: "GARUDA", investigator: "RUDRA", steward: "KESHAVA" };

test("three voice scripts carry the agent names and stay within length", async () => {
  const brief = await createTestBriefForChannelTest(agents, await mkdtemp(join(tmpdir(), "dc-voice-")));
  assert.equal(brief.voiceNotes?.length, 3);
  for (const note of brief.voiceNotes ?? []) {
    assert.ok(note.script.includes(note.name));
    const words = note.script.split(/\s+/).length;
    assert.ok(words >= 55 && words <= 85, `${note.id}: ${words} words`);
  }
});

test("notes are saved and a torn last log line is removed", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "dc-note-"));
  const { mkdir } = await import("node:fs/promises");
  const runDir = runDirectory(dataDir, "run-1");
  await mkdir(runDir, { recursive: true });
  await writeFile(join(runDir, "run.json"), "{}");
  await addNote(dataDir, "run-1", "pulled the plug");
  assert.deepEqual(await readNotes(runDir), ["Human note: pulled the plug"]);
  await writeFile(join(runDir, "torn.jsonl"), "{}\n{\"half");
  assert.deepEqual(await trimTornLines(runDir), ["torn.jsonl"]);
  assert.equal(await readFile(join(runDir, "torn.jsonl"), "utf8"), "{}\n");
});
