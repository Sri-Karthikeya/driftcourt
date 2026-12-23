import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { ensurePrivateDir } from "./security.js";

export type AgentId = "observer" | "investigator" | "steward";
export interface AgentProfile { readonly voice?: string; readonly persona?: string; readonly color?: string }
export type AgentProfiles = Partial<Record<AgentId, AgentProfile>>;

export async function loadProfiles(dataDir: string): Promise<AgentProfiles> {
  const raw = await readFile(join(resolve(dataDir), "agents.yaml"), "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return (parse(raw) ?? {}) as AgentProfiles;
}

export async function saveProfiles(dataDir: string, profiles: AgentProfiles): Promise<void> {
  const directory = await ensurePrivateDir(resolve(dataDir));
  await writeFile(join(directory, "agents.yaml"), stringify(profiles), { mode: 0o600 });
}
