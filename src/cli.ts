#!/usr/bin/env node
import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_CONFIG, applyAgentName, loadConfig, setInvestigatorProfile } from "./config.js";
import { discover, initialize, inspectEnvironment } from "./doctor.js";
import { ensurePrivateDir } from "./security.js";
import { parseDuration } from "./duration.js";

const [command = "--help", ...args] = process.argv.slice(2);
try {
  if (command === "--help" || command === "-h" || command === "help") printHelp();
  else if (command === "init") {
    const flags = Object.fromEntries(args.reduce<string[][]>((out, arg, index) => {
      if (arg.startsWith("--") && args[index + 1] && !args[index + 1]?.startsWith("--")) out.push([arg.slice(2), args[index + 1] ?? ""]);
      return out;
    }, []));
    const config = await loadConfig({ overrides: {
      ...(flags["data-dir"] ? { dataDir: flags["data-dir"] } : {}),
      agents: {
        ...(flags["observer-name"] ? { observer: flags["observer-name"] } : {}),
        ...(flags["investigator-name"] ? { investigator: flags["investigator-name"] } : {}),
        ...(flags["steward-name"] ? { steward: flags["steward-name"] } : {}),
      },
    } });
    const result = await initialize(config.dataDir, process.cwd(), config.agents);
    console.log(`Private config: ${result.configPath}\nPrivate env file: ${result.envPath}\nProject .gitignore protects local state: ${result.gitignoreSafe ? "yes" : "no (add .driftcourt/ and .env)"}`);
  } else if (command === "doctor") {
    const checks = await inspectEnvironment();
    for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}${check.fix ? `\n  Fix: ${check.fix}` : ""}`);
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } else if (command === "preflight") {
    const config = await loadConfig();
    const checks = await inspectEnvironment();
    const privateDir = await ensurePrivateDir(config.dataDir);
    checks.push({ name: "Private state", ok: true, detail: privateDir });
    for (const check of checks) console.log(`${check.ok ? "✓" : "✗"} ${check.name}: ${check.detail}${check.fix ? `\n  Fix: ${check.fix}` : ""}`);
    if (checks.some((check) => !check.ok)) process.exitCode = 1;
  } else if (command === "agents") {
    const config = await loadConfig();
    const names = { ...config.agents };
    if (args[0] === "list" || !args.length) console.log(Object.entries(names).map(([id, name]) => `${id}: ${name}`).join("\n"));
    else if (args[0] === "rename" && args.length === 3) {
      const id = args[1];
      if (id !== "observer" && id !== "investigator" && id !== "steward") throw new Error("agent id must be observer, investigator or steward");
      const updated = applyAgentName(config, id, args[2] ?? "");
      const path = join(config.dataDir, "config.yaml");
      await ensurePrivateDir(config.dataDir);
      const content = await readFile(path, "utf8").catch(() => "");
      const key = `  ${id}:`;
      const next = content.includes(key) ? content.replace(new RegExp(`^  ${id}:.*$`, "m"), `  ${id}: ${updated.agents[id]}`) : `${content.trimEnd()}\nagents:\n  ${id}: ${updated.agents[id]}\n`;
      await writeFile(path, next, { mode: 0o600 });
      console.log(`${id} renamed to ${updated.agents[id]}`);
    } else throw new Error("usage: driftcourt agents list | rename <id> <display-name>");
  } else if (command === "providers") {
    if (args[0] !== "set" || args[1] !== "investigator" || args.length !== 3) throw new Error("usage: driftcourt providers set investigator <profile-id>");
    const config = await loadConfig();
    const path = await setInvestigatorProfile(args[2] ?? "", config.dataDir);
    console.log(`investigator reasoning profile set to ${args[2]} (${path})`);
  } else if (command === "coding-agent" && args[0] === "check") {
    const config = await loadConfig();
    const result = await discover(config.codingAgent.tirion.bin, ["--version"]);
    console.log(`${result.ok ? "available" : "unavailable"}: ${result.output || "Tirion not found"}`);
    if (result.ok) {
      const help = await discover(config.codingAgent.tirion.bin, ["help", "headless"]);
      console.log(`headless prompt support: ${help.ok && help.output.includes("--prompt") ? "detected" : "not established"}`);
    } else process.exitCode = 1;
  } else if (command === "start") {
    const selected: Record<string, string> = Object.fromEntries(args.reduce<string[][]>((out, arg, index) => {
      if (arg.startsWith("--") && args[index + 1] && !args[index + 1]?.startsWith("--")) out.push([arg.slice(2), args[index + 1] ?? ""]);
      return out;
    }, []));
    const config = await loadConfig({ overrides: { agents: {
      ...(selected["observer-name"] ? { observer: selected["observer-name"] } : {}),
      ...(selected["investigator-name"] ? { investigator: selected["investigator-name"] } : {}),
      ...(selected["steward-name"] ? { steward: selected["steward-name"] } : {}),
    } } });
    const durationModes = Number(selected.duration !== undefined) + Number(args.includes("--continuous"));
    if (durationModes !== 1) throw new Error("start requires exactly one of --duration <value> or --continuous");
    if (selected.duration !== undefined) {
      try { parseDuration(selected.duration); }
      catch { throw new Error("invalid --duration; use a positive value such as 30m or 4h"); }
    }
    console.log(`Validated start overrides: ${JSON.stringify({ agents: config.agents, duration: selected.duration ?? "continuous" })}`);
    console.log("Phase 2 does not start a cluster workflow; Phase 3 owns collection/start execution.");
  } else throw new Error(`unknown command: ${command}`);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
function printHelp(): void {
  console.log("DriftCourt\n  init [--data-dir PATH]\n  doctor\n  preflight\n  agents list | rename <observer|investigator|steward> <name>\n  providers set investigator <profile-id>\n  coding-agent check\n  start (--duration VALUE | --continuous) [--observer-name NAME] [--investigator-name NAME] [--steward-name NAME]");
}
