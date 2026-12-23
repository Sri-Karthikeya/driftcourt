import { execFile as execFileCallback } from "node:child_process";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { AgentId, AgentProfiles } from "../profiles.js";
import type { DawnBriefFacts } from "./dawn-brief.js";

const execFile = promisify(execFileCallback);

export interface VoiceNote {
  readonly id: AgentId;
  readonly name: string;
  readonly script: string;
  readonly textPath: string;
  readonly audioPath?: string;
  readonly unavailable?: string;
}

const ESPEAK_VOICES: Record<AgentId, string> = { observer: "en-us", investigator: "en-gb", steward: "en-gb-scotland" };
const OPENERS: Record<string, string> = { calm: "Hey, quick and calm.", blunt: "Straight up.", relaxed: "Yo, easy one." };
const DEFAULT_PERSONA: Record<AgentId, string> = { observer: "calm", investigator: "blunt", steward: "relaxed" };
const count = (value: number, word: string): string => `${value} ${word}${value === 1 ? "" : "s"}`;

/** Every number and status comes straight from the facts. No model writes these. */
export function voiceScripts(facts: DawnBriefFacts, profiles: AgentProfiles = {}): Readonly<Record<AgentId, string>> {
  const c = facts.counts;
  const intro = (id: AgentId, role: string): string => {
    const persona = profiles[id]?.persona ?? DEFAULT_PERSONA[id];
    const opener = persona.startsWith("custom:") ? persona.slice(7) : OPENERS[persona] ?? "Hey.";
    return `${opener} ${facts.agentNames[id]} here, your ${role}.`;
  };
  return {
    observer: `${intro("observer", "observer")} I logged ${count(c.scans, "scan")} across ${facts.namespaces.join(" and ")}. Clean scans: ${c.cleanScans}. Scans with drift: ${c.driftScans}. Partial: ${c.partialScans}. Unavailable: ${c.unavailableScans}. Latest app health reads ${facts.latestHealth.status}. I only read the cluster and never changed a thing. The full receipts are in the written report, so peek there before you call it a night.`,
    investigator: `${intro("investigator", "investigator")} I recorded ${count(c.verdicts, "verdict")} on the findings. Ready to adopt: ${c.adoptCandidates}. Unsafe: ${c.unsafeVerdicts}. Controller managed: ${c.controllerManagedVerdicts}. Drift to review: ${c.driftReviewVerdicts}. Waiting on a human: ${c.needsHumanVerdicts}. Overall the shift reads ${facts.overall}. Unsafe stuff stays blocked, no matter how anyone asks. Check the written report for the why behind each call.`,
    steward: `${intro("steward", "steward")} I handled ${count(c.stewardTasks, "Git task")}. Pull requests ready for review: ${c.readyForReviewPrs}. Nothing gets merged by me, and nothing in the cluster gets touched. A task only counts as ready when the checks and the quality gate both pass. Your next move: ${facts.nextMove} Open the written report for links, files and anything still blocked.`,
  };
}

/** Writes a script per agent, plus OGG audio when a speech engine is installed. */
export async function writeVoiceNotes(outputDir: string, facts: DawnBriefFacts, profiles: AgentProfiles = {}, env: NodeJS.ProcessEnv = process.env): Promise<readonly VoiceNote[]> {
  const scripts = voiceScripts(facts, profiles);
  const engine = env.DRIFTCOURT_TTS ?? "espeak";
  const models = (env.DRIFTCOURT_PIPER_MODELS ?? "").split(",").filter(Boolean);
  const notes: VoiceNote[] = [];
  for (const [index, id] of (["observer", "investigator", "steward"] as const).entries()) {
    const textPath = join(outputDir, `voice-${id}.txt`);
    await writeFile(textPath, `${scripts[id]}\n`, "utf8");
    const note = { id, name: facts.agentNames[id], script: scripts[id], textPath };
    const wav = join(outputDir, `voice-${id}.wav`);
    const audioPath = join(outputDir, `voice-${id}.ogg`);
    try {
      if (engine === "off") throw new Error("audio is switched off");
      if (engine === "piper") {
        const model = profiles[id]?.voice ?? models[index];
        if (!model) throw new Error("no piper voice model is configured");
        const run = execFile("piper", ["--model", model, "--output_file", wav], { timeout: 120_000 });
        run.child.stdin?.end(scripts[id]);
        await run;
      } else {
        await execFile("espeak-ng", ["-v", profiles[id]?.voice ?? ESPEAK_VOICES[id], "-s", "160", "-w", wav, "-f", textPath], { timeout: 120_000 });
      }
      await execFile("ffmpeg", ["-y", "-loglevel", "error", "-i", wav, "-c:a", "libopus", audioPath], { timeout: 120_000 });
      notes.push({ ...note, audioPath });
    } catch (error) {
      notes.push({ ...note, unavailable: error instanceof Error ? error.message.split("\n")[0] ?? "speech failed" : "speech failed" });
    } finally {
      await rm(wav, { force: true });
    }
  }
  return notes;
}
