import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

const name = z.string().trim().min(2).max(24).regex(/^[\p{L}\p{N} -]+$/u);
const schema = z.object({
  dataDir: z.string().min(1),
  agents: z.object({ observer: name, investigator: name, steward: name }),
  providers: z.object({
    profiles: z.record(z.string(), z.object({ adapter: z.string().min(1), route: z.string().optional(), timeoutMs: z.number().int().positive().default(60_000), retries: z.number().int().min(0).max(5).default(1) })).default({}),
    fallbacks: z.array(z.string()).default([]),
    investigatorProfile: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/).default("reasoning-default"),
  }).default({ profiles: {}, fallbacks: [], investigatorProfile: "reasoning-default" }),
  codingAgent: z.object({
    adapter: z.literal("tirion").default("tirion"),
    tirion: z.object({
      bin: z.string().default("tirion"),
      accessProfile: z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/).default("driftcourt-task"),
      timeoutSec: z.number().int().positive().max(86_400).default(900),
    }).default({ bin: "tirion", accessProfile: "driftcourt-task", timeoutSec: 900 }),
  }).default({ adapter: "tirion", tirion: { bin: "tirion", accessProfile: "driftcourt-task", timeoutSec: 900 } }),
}).superRefine((config, ctx) => {
  const folded = Object.values(config.agents).map((value) => value.toLocaleLowerCase("en-US"));
  if (new Set(folded).size !== folded.length) ctx.addIssue({ code: "custom", path: ["agents"], message: "display names must be unique" });
});

export type DriftCourtConfig = z.infer<typeof schema>;
export const DEFAULT_CONFIG: DriftCourtConfig = {
  dataDir: join(homedir(), ".driftcourt"),
  agents: { observer: "GARUDA", investigator: "RUDRA", steward: "KESHAVA" },
  providers: { profiles: {}, fallbacks: [], investigatorProfile: "reasoning-default" },
  codingAgent: { adapter: "tirion", tirion: { bin: "tirion", accessProfile: "driftcourt-task", timeoutSec: 900 } },
};

export async function loadConfig(options: { cwd?: string; home?: string; overrides?: Record<string, unknown> } = {}): Promise<DriftCourtConfig> {
  const cwd = resolve(options.cwd ?? process.cwd());
  const home = resolve(options.home ?? homedir());
  let merged: Record<string, unknown> = structuredClone(DEFAULT_CONFIG);
  for (const path of [join(home, ".driftcourt", "config.yaml"), join(cwd, ".driftcourt", "config.yaml")]) {
    try {
      const source: unknown = parseYaml(await readFile(path, "utf8"));
      if (source !== undefined) merged = deepMerge(merged, asObject(source, path));
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
      throw new Error(`invalid config ${path}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  const envOverrides: Record<string, unknown> = {};
  if (process.env.DRIFTCOURT_DATA_DIR) envOverrides.dataDir = process.env.DRIFTCOURT_DATA_DIR;
  if (process.env.DRIFTCOURT_TIRION_BIN || process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE) {
    envOverrides.codingAgent = {
      tirion: {
        ...(process.env.DRIFTCOURT_TIRION_BIN ? { bin: process.env.DRIFTCOURT_TIRION_BIN } : {}),
        ...(process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE ? { accessProfile: process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE } : {}),
      },
    };
  }
  merged = deepMerge(merged, envOverrides);
  merged = deepMerge(merged, options.overrides ?? {});
  const parsed = schema.safeParse(merged);
  if (!parsed.success) throw new Error(`invalid config: ${parsed.error.issues.map((issue) => `${issue.path.join(".") || "config"}: ${issue.message}`).join("; ")}`);
  return parsed.data;
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(`${path}: expected a YAML mapping`);
  return value as Record<string, unknown>;
}
function deepMerge(base: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const out = structuredClone(base);
  for (const [key, value] of Object.entries(next)) {
    const previous = out[key];
    out[key] = typeof previous === "object" && previous !== null && !Array.isArray(previous) && typeof value === "object" && value !== null && !Array.isArray(value)
      ? deepMerge(previous as Record<string, unknown>, value as Record<string, unknown>) : value;
  }
  return out;
}

export async function setInvestigatorProfile(profileId: string, dataDir = DEFAULT_CONFIG.dataDir): Promise<string> {
  const checked = z.string().trim().min(1).max(80).regex(/^[A-Za-z0-9._-]+$/).safeParse(profileId);
  if (!checked.success) throw new Error("reasoning profile id must contain only letters, numbers, dot, underscore or hyphen");
  const directory = resolve(dataDir);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);
  const path = join(directory, "config.yaml");
  const original = await readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
  const parsed: unknown = original ? parseYaml(original) : {};
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) throw new Error("config root must be a YAML mapping");
  const root = parsed as Record<string, unknown>;
  const existingProviders = root.providers;
  if (existingProviders !== undefined && (typeof existingProviders !== "object" || existingProviders === null || Array.isArray(existingProviders))) throw new Error("providers config must be a YAML mapping");
  root.providers = { ...(existingProviders as Record<string, unknown> | undefined), investigatorProfile: checked.data };
  await writeFile(path, stringifyYaml(root), { mode: 0o600 });
  await chmod(path, 0o600);
  return path;
}

export function applyAgentName(config: DriftCourtConfig, id: "observer" | "investigator" | "steward", displayName: string): DriftCourtConfig {
  const candidate = schema.parse({ ...config, agents: { ...config.agents, [id]: displayName } });
  return candidate;
}
