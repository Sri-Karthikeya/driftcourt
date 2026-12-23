import { execFile as execFileCallback } from "node:child_process";
import { access, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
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
// Three different neural voices (download them with scripts/setup-voices.sh).
const PIPER_VOICES: Record<AgentId, string> = { observer: "en_US-amy-medium", investigator: "en_GB-alan-medium", steward: "en_US-ryan-high" };
const OPENERS: Record<string, string> = { calm: "Heyyy bestie, soft check in.", blunt: "Okay, no cap.", relaxed: "Yo yo, chill update." };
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
    observer: `${intro("observer", "observer")} I did ${count(c.scans, "scan")} on ${facts.namespaces.join(" and ")}. Clean: ${c.cleanScans}. Drift: ${c.driftScans}. Partial: ${c.partialScans}. Unavailable: ${c.unavailableScans}. App health is giving ${facts.latestHealth.status}. I only looked, I touched nothing. Receipts are in the written report.`,
    investigator: `${intro("investigator", "investigator")} I dropped ${count(c.verdicts, "verdict")}. Ready to adopt: ${c.adoptCandidates}. Unsafe: ${c.unsafeVerdicts}. Controller managed: ${c.controllerManagedVerdicts}. Drift to review: ${c.driftReviewVerdicts}. Needs a human: ${c.needsHumanVerdicts}. Overall vibe: ${facts.overall}. Unsafe stuff stays blocked, period.`,
    steward: `${intro("steward", "steward")} I handled ${count(c.stewardTasks, "Git task")}. Pull requests ready for review: ${c.readyForReviewPrs}. I merge nothing and the cluster stays untouched. Your next move: ${facts.nextMove}`,
  };
}

/** Writes a script per agent, plus OGG audio when a speech engine is installed. */
export async function writeVoiceNotes(outputDir: string, facts: DawnBriefFacts, profiles: AgentProfiles = {}, env: NodeJS.ProcessEnv = process.env): Promise<readonly VoiceNote[]> {
  const scripts = voiceScripts(facts, profiles);
  const engine = env.DRIFTCOURT_TTS ?? "auto";
  const voiceDir = env.DRIFTCOURT_VOICE_DIR ?? join(homedir(), ".driftcourt", "voices");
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
      const custom = profiles[id]?.voice;
      const model = custom?.endsWith(".onnx") ? custom : models[index] ?? join(voiceDir, `${PIPER_VOICES[id]}.onnx`);
      const usePiper = engine === "piper" || (engine === "auto" && await access(model).then(() => true, () => false));
      if (usePiper) {
        const run = execFile("piper", ["-m", model, "-f", wav], { timeout: 120_000 });
        run.child.stdin?.end(scripts[id]);
        await run;
      } else {
        console.warn(`Piper voice not found for ${id}, using the robotic espeak voice. Run scripts/setup-voices.sh.`);
        const espeakVoice = custom && !custom.endsWith(".onnx") ? custom : ESPEAK_VOICES[id];
        await execFile("espeak-ng", ["-v", espeakVoice, "-s", "160", "-w", wav, "-f", textPath], { timeout: 120_000 });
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
