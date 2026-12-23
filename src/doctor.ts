import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile, chmod } from "node:fs/promises";
import { join } from "node:path";
import { ensurePrivateDir } from "./security.js";
import { DEFAULT_CONFIG, loadConfig } from "./config.js";

export interface Check { readonly name: string; readonly ok: boolean; readonly detail: string; readonly fix?: string }
export async function discover(command: string, args: readonly string[], timeoutMs = 4_000): Promise<{ ok: boolean; output: string; code: number | null }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { stdio: ["ignore", "pipe", "pipe"], env: { PATH: process.env.PATH ?? "" } });
    let output = "";
    const timer = setTimeout(() => { child.kill("SIGKILL"); resolve({ ok: false, output: "timed out", code: null }); }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
    child.once("error", (error) => { clearTimeout(timer); resolve({ ok: false, output: error.message, code: null }); });
    child.once("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, output: output.trim(), code }); });
  });
}
export async function inspectEnvironment(configPath?: string): Promise<Check[]> {
  const checks: Check[] = [];
  try {
    const osRelease = await readFile("/etc/os-release", "utf8");
    const supported = /^ID=ubuntu$/m.test(osRelease) && /^VERSION_ID="?24\.04"?$/m.test(osRelease);
    checks.push({ name: "Operating system", ok: supported, detail: osRelease.match(/^PRETTY_NAME=\"?(.+?)\"?$/m)?.[1] ?? "unknown Linux", ...(!supported ? { fix: "Use Ubuntu 24.04; other platforms are not qualified." } : {}) });
  } catch {
    checks.push({ name: "Operating system", ok: false, detail: "could not read /etc/os-release", fix: "Use a qualified Ubuntu 24.04 environment." });
  }
  for (const [name, command, args, fix] of [
    ["Node.js", process.execPath, ["--version"], "Install Node.js >=22.18 using an approved user-level installer."],
    ["npm", "npm", ["--version"], "Install npm with the supported Node.js distribution."],
    ["Git", "git", ["--version"], "Install Git using the Ubuntu package instructions."],
    ["Omega CLI", "omega", ["--version"], "Install the official Omega CLI; do not use npx omega."],
    ["Tirion CLI", "tirion", ["--version"], "Install Tirion using its official user-level installer."],
  ] as const) {
    const result = await discover(command, args);
    checks.push({ name, ok: result.ok, detail: result.ok ? result.output.split("\n")[0] ?? "available" : result.output || "not found", ...(!result.ok ? { fix } : {}) });
  }
  try {
    const config = await loadConfig();
    checks.push({ name: "Configuration", ok: true, detail: configPath ?? "valid merged defaults/config" });
    checks.push({ name: "Reasoning providers", ok: true, detail: Object.keys(config.providers.profiles).length === 0
      ? "no provider profiles configured; deterministic mode remains available"
      : `${Object.keys(config.providers.profiles).length} profile(s) configured; no credentials were inspected` });
  } catch (error) {
    checks.push({ name: "Configuration", ok: false, detail: error instanceof Error ? error.message : String(error), fix: "Fix the named config key and rerun driftcourt doctor." });
  }
  return checks;
}
export async function initialize(dataDir = DEFAULT_CONFIG.dataDir, cwd = process.cwd(), agents = DEFAULT_CONFIG.agents): Promise<{ configPath: string; envPath: string; gitignoreSafe: boolean }> {
  const privateDir = await ensurePrivateDir(dataDir);
  const configPath = join(privateDir, "config.yaml");
  const envPath = join(privateDir, ".env");
  await mkdir(privateDir, { recursive: true, mode: 0o700 });
  try { await readFile(configPath, "utf8"); } catch { await writeFile(configPath, renderConfig(dataDir, agents), { mode: 0o600, flag: "wx" }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; }); }
  try { await readFile(envPath, "utf8"); } catch { await writeFile(envPath, "# Add secrets yourself; DriftCourt does not manage credentials.\n", { mode: 0o600, flag: "wx" }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; }); }
  await chmod(configPath, 0o600);
  await chmod(envPath, 0o600);
  let gitignoreSafe = false;
  try { gitignoreSafe = (await readFile(join(cwd, ".gitignore"), "utf8")).split(/\r?\n/).some((line) => line.trim() === ".driftcourt/" || line.trim() === ".env"); } catch { gitignoreSafe = false; }
  return { configPath, envPath, gitignoreSafe };
}
function renderConfig(dataDir: string, agents: typeof DEFAULT_CONFIG.agents): string {
  return `dataDir: ${JSON.stringify(dataDir)}\nagents:\n  observer: ${agents.observer}\n  investigator: ${agents.investigator}\n  steward: ${agents.steward}\nproviders:\n  profiles: {}\n  fallbacks: []\n  investigatorProfile: reasoning-default\ncodingAgent:\n  adapter: tirion\n  tirion:\n    bin: tirion\n    accessProfile: driftcourt-task\n    timeoutSec: 900\n`;
}
