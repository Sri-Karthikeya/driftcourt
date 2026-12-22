import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { createRedactor, ensurePrivateDir } from "../security.js";
import { validateTaskChanges } from "./task-validation.js";

const execFile = promisify(execFileCallback);
const taskIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).refine((value) => !value.startsWith("sess_"));
const taskResultFileSchema = z.object({
  outcome: z.object({ status: z.string() }).optional(),
  exit_classification: z.string().optional(),
  session_id: z.string().optional(),
  summary: z.string().optional(),
  usage: z.unknown().optional(),
}).passthrough();
const ALLOWED_ENV_KEYS = new Set(["PATH", "HOME", "TIRION_HOME", "XDG_CONFIG_HOME", "TMPDIR", "LANG", "LC_ALL"]);

export interface CodingTask {
  readonly taskId: string;
  /** Unique per invocation; taskId remains bound to the checked-out task branch. */
  readonly artifactId?: string;
  readonly sessionId: string;
  readonly workspace: string;
  readonly promptFile: string;
  readonly allowedPaths: readonly string[];
  readonly timeoutMs: number;
}
export type CodingTaskStatus = "succeeded" | "incomplete" | "failed" | "denied" | "timeout" | "cancelled" | "unavailable";
export interface CodingTaskResult {
  readonly status: CodingTaskStatus;
  readonly exitCode: number | null;
  readonly exitClassification?: string;
  readonly sessionId: string;
  readonly changedFiles: readonly string[];
  readonly diffPath: string;
  readonly outputPath: string;
  readonly resultFilePath?: string;
  readonly usage?: unknown;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly adapter: "tirion";
  readonly adapterVersion: string;
}
export interface TirionCapabilities {
  readonly version: string;
  readonly prompt: boolean;
  readonly cd: boolean;
  readonly resultJson: boolean;
  readonly resultFile: boolean;
  readonly timeout: boolean;
  readonly sessionId: boolean;
  readonly permissionMode: boolean;
  readonly accessProfile: boolean;
  readonly shellSandbox: boolean;
}
export interface TirionSafetyAttestation {
  readonly accessProfile: string;
  readonly verifiedAt: string;
  readonly shellSandboxMode: "required";
  readonly writesLimitedToWorktree: true;
  readonly networkDenied: true;
  readonly privilegedOperationsDenied: true;
}
export interface TirionAdapterOptions {
  readonly binary?: string;
  readonly privateRoot: string;
  readonly worktreeRoot?: string;
  readonly accessProfile?: string;
  /** Produced only after host-side policy and required sandbox behavior are independently verified. */
  readonly safetyAttestation?: TirionSafetyAttestation;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}
export interface TirionCheck {
  readonly available: boolean;
  readonly safeToRun: boolean;
  readonly capabilities?: TirionCapabilities;
  readonly warnings: readonly string[];
}

export class TirionAdapter {
  readonly #binary: string;
  readonly #privateRoot: string;
  readonly #worktreeRoot: string;
  readonly #accessProfile: string | undefined;
  readonly #safetyAttestation: TirionSafetyAttestation | undefined;
  readonly #environment: Readonly<Record<string, string | undefined>>;

  constructor(options: TirionAdapterOptions) {
    if (!isAbsolute(options.privateRoot)) throw new Error("Tirion privateRoot must be absolute");
    this.#binary = options.binary ?? "tirion";
    this.#privateRoot = resolve(options.privateRoot);
    if (options.worktreeRoot !== undefined && !isAbsolute(options.worktreeRoot)) throw new Error("Tirion worktreeRoot must be absolute");
    this.#worktreeRoot = resolve(options.worktreeRoot ?? options.privateRoot);
    this.#accessProfile = options.accessProfile;
    this.#safetyAttestation = options.safetyAttestation;
    this.#environment = options.environment ?? process.env;
  }

  async discover(): Promise<TirionCapabilities> {
    const versionResult = await runCapture(this.#binary, ["--version"], minimalEnvironment(this.#environment), 5_000);
    const helpResult = await runCapture(this.#binary, ["--help"], minimalEnvironment(this.#environment), 5_000);
    if (versionResult.code !== 0 || helpResult.code !== 0) throw new Error("Tirion version or help discovery failed");
    const version = /tirion\s+([^\s]+)/i.exec(versionResult.stdout)?.[1] ?? versionResult.stdout.trim().split(/\s+/)[0] ?? "unknown";
    const help = `${helpResult.stdout}\n${helpResult.stderr}`;
    const has = (flag: string): boolean => new RegExp(`(?:^|\\s)${escapeRegex(flag)}(?:\\s|$)`, "m").test(help);
    return {
      version,
      prompt: has("--prompt"),
      cd: has("--cd") || has("-C"),
      resultJson: has("--format") && /result-json/.test(help),
      resultFile: has("--result-file"),
      timeout: has("--timeout"),
      sessionId: has("--session-id"),
      permissionMode: has("--prompt-permission-mode") && /fail-on-ask/.test(help),
      accessProfile: has("--access-profile"),
      shellSandbox: has("--shell-sandbox") && /required/.test(help),
    };
  }

  async check(): Promise<TirionCheck> {
    let capabilities: TirionCapabilities;
    try { capabilities = await this.discover(); }
    catch { return { available: false, safeToRun: false, warnings: ["Tirion could not be discovered"] }; }
    const missing = Object.entries(capabilities).filter(([key, value]) => key !== "version" && value === false).map(([key]) => key);
    const warnings: string[] = [];
    if (missing.length) warnings.push(`required headless capability missing: ${missing.join(", ")}`);
    if (!this.#accessProfile) warnings.push("an explicit restricted Tirion access profile is required");
    const attestation = this.#safetyAttestation;
    const verifiedAt = attestation ? Date.parse(attestation.verifiedAt) : Number.NaN;
    const attestationValid = Boolean(attestation && attestation.accessProfile === this.#accessProfile && attestation.shellSandboxMode === "required" &&
      attestation.writesLimitedToWorktree === true && attestation.networkDenied === true && attestation.privilegedOperationsDenied === true &&
      Number.isFinite(verifiedAt) && Date.now() >= verifiedAt && Date.now() - verifiedAt <= 15 * 60_000);
    if (!attestationValid) warnings.push("effective OS sandbox and least-privilege permissions lack a current matching verification attestation");
    return { available: true, safeToRun: missing.length === 0 && Boolean(this.#accessProfile) && attestationValid, capabilities, warnings };
  }

  async run(task: CodingTask): Promise<CodingTaskResult> {
    const startedAt = new Date().toISOString();
    const check = await this.check();
    const capabilities = check.capabilities;
    const version = capabilities?.version ?? "unknown";
    const paths = taskPaths(task);
    const artifactId = task.artifactId ?? task.taskId;
    const base = { sessionId: task.sessionId, changedFiles: [] as readonly string[], diffPath: join(this.#privateRoot, `${artifactId}.diff`), outputPath: join(this.#privateRoot, `${artifactId}.output.log`), startedAt, adapter: "tirion" as const, adapterVersion: version };
    if (!check.safeToRun || !capabilities) return { ...base, status: "denied", exitCode: null, exitClassification: check.warnings.join("; "), finishedAt: new Date().toISOString() };
    if (!taskIdSchema.safeParse(task.taskId).success || !taskIdSchema.safeParse(artifactId).success || !taskIdSchema.safeParse(task.sessionId).success || !paths.ok) {
      return { ...base, status: "denied", exitCode: null, exitClassification: paths.reason ?? "invalid task identity", finishedAt: new Date().toISOString() };
    }
    await ensurePrivateDir(this.#privateRoot);
    const privateRoot = await realpath(this.#privateRoot);
    const worktreeRoot = await realpath(this.#worktreeRoot).catch(() => undefined);
    const workspace = await realpath(task.workspace).catch(() => undefined);
    if (!worktreeRoot || !workspace || !isWithin(worktreeRoot, workspace) || workspace === worktreeRoot) {
      return { ...base, status: "denied", exitCode: null, exitClassification: "workspace is outside the configured private worktree root", finishedAt: new Date().toISOString() };
    }
    const promptStat = await lstat(task.promptFile).catch(() => undefined);
    if (!promptStat?.isFile() || promptStat.isSymbolicLink()) return { ...base, status: "failed", exitCode: null, exitClassification: "prompt file is missing or unsafe", finishedAt: new Date().toISOString() };
    const promptFile = await realpath(task.promptFile);
    if (!isWithin(privateRoot, promptFile)) return { ...base, status: "denied", exitCode: null, exitClassification: "prompt file is outside private state", finishedAt: new Date().toISOString() };
    if (!await isTaskBranchWorkspace(workspace, task.taskId)) {
      return { ...base, status: "denied", exitCode: null, exitClassification: "workspace is not the task-specific Git worktree", finishedAt: new Date().toISOString() };
    }
    const resultFilePath = join(privateRoot, `${artifactId}.result.json`);
    const outputPath = join(privateRoot, `${artifactId}.output.log`);
    const diffPath = join(privateRoot, `${artifactId}.diff`);
    if (await pathExists(resultFilePath) || await pathExists(outputPath) || await pathExists(diffPath)) {
      return { ...base, status: "incomplete", exitCode: null, exitClassification: "task artifacts already exist; recovery must inspect them before retry", finishedAt: new Date().toISOString(), resultFilePath };
    }
    const args = [
      "--cd", resolve(task.workspace),
      "--prompt", `@${promptFile}`,
      "--format", "result-json",
      "--result-file", resultFilePath,
      "--session-id", task.sessionId,
      "--timeout", String(Math.ceil(task.timeoutMs / 1_000)),
      "--prompt-permission-mode", "fail-on-ask",
      "--access-profile", this.#accessProfile!,
      "--shell-sandbox", "required",
    ];
    const safeEnv = minimalEnvironment(this.#environment);
    let processResult: ProcessResult;
    try {
      processResult = await runChild(this.#binary, args, safeEnv, task.timeoutMs);
    } catch {
      return { ...base, status: "unavailable", exitCode: null, exitClassification: "Tirion could not start", finishedAt: new Date().toISOString() };
    }
    const redactor = createRedactor();
    const output = redactor(`${processResult.stdout}\n${processResult.stderr}`);
    await writeFile(outputPath, output, { mode: 0o600 });
    await chmod(outputPath, 0o600);
    const changedFiles = await readChangedFiles(workspace).catch(() => [] as string[]);
    const diff = await readDiff(workspace).catch(() => "");
    const validation = await validateTaskChanges(workspace, task.allowedPaths, changedFiles);
    await writeFile(diffPath, redactor(diff), { mode: 0o600 });
    await chmod(diffPath, 0o600);
    const resultRaw = await readFile(resultFilePath, "utf8").catch(() => undefined);
    if (resultRaw === undefined) {
      return { ...base, status: processResult.timedOut ? "timeout" : "failed", exitCode: processResult.code, exitClassification: "Tirion result file is missing", changedFiles, finishedAt: new Date().toISOString() };
    }
    const redactedResult = redactor(resultRaw);
    await writeFile(resultFilePath, redactedResult, { mode: 0o600 });
    await chmod(resultFilePath, 0o600);
    let parsed: z.infer<typeof taskResultFileSchema>;
    try {
      const json: unknown = JSON.parse(redactedResult);
      parsed = taskResultFileSchema.parse(json);
    } catch {
      return { ...base, status: processResult.timedOut ? "timeout" : "failed", exitCode: processResult.code, exitClassification: "Tirion result file is malformed", changedFiles, finishedAt: new Date().toISOString(), resultFilePath };
    }
    const classification = parsed.outcome?.status ?? parsed.exit_classification;
    const reportedStatus = processResult.timedOut ? "timeout" : mapStatus(classification, processResult.code);
    const sessionMismatch = parsed.session_id !== undefined && parsed.session_id !== task.sessionId;
    const status = sessionMismatch ? "failed" : reportedStatus === "succeeded" && !validation.ok ? "failed" : reportedStatus;
    const exitClassification = sessionMismatch
      ? "Tirion result session ID did not match the task"
      : !validation.ok && reportedStatus === "succeeded"
        ? `Tirion task validation failed: ${validation.errors.join("; ")}`
        : classification;
    return {
      ...base, status, exitCode: processResult.code, ...(exitClassification ? { exitClassification: redactor(exitClassification) } : {}), changedFiles,
      finishedAt: new Date().toISOString(), resultFilePath,
      ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
    };
  }
}

async function isTaskBranchWorkspace(workspace: string, taskId: string): Promise<boolean> {
  try {
    const [top, branch] = await Promise.all([
      execFile("git", ["-C", workspace, "rev-parse", "--show-toplevel"], { encoding: "utf8", timeout: 5_000 }),
      execFile("git", ["-C", workspace, "branch", "--show-current"], { encoding: "utf8", timeout: 5_000 }),
    ]);
    return resolve(top.stdout.trim()) === workspace && branch.stdout.trim() === `driftcourt/${taskId.toLowerCase()}`;
  } catch { return false; }
}
async function pathExists(path: string): Promise<boolean> {
  try { await lstat(path); return true; } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}
function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
function taskPaths(task: CodingTask): { ok: boolean; reason?: string } {
  if (!isAbsolute(task.workspace) || !isAbsolute(task.promptFile)) return { ok: false, reason: "workspace and promptFile must be absolute" };
  if (!Number.isSafeInteger(task.timeoutMs) || task.timeoutMs < 1) return { ok: false, reason: "timeoutMs must be positive" };
  if (!task.allowedPaths.length || task.allowedPaths.some((file) => isAbsolute(file) || file.includes("\\") || file.split("/").some((part) => !part || part === "." || part === ".."))) {
    return { ok: false, reason: "allowedPaths must be safe relative paths" };
  }
  return { ok: true };
}
function minimalEnvironment(input: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
  const result: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_ENV_KEYS) if (input[key] !== undefined) result[key] = input[key];
  return result;
}
interface ProcessResult { readonly code: number | null; readonly stdout: string; readonly stderr: string; readonly timedOut: boolean }
function runCapture(binary: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ProcessResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(binary, [...args], { env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => { clearTimeout(timer); resolveResult({ code, stdout, stderr, timedOut: false }); });
  });
}
function runChild(binary: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<ProcessResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(binary, [...args], { env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let bytes = 0;
    const terminate = (): void => { if (child.pid) { try { process.kill(process.platform === "win32" ? child.pid : -child.pid, "SIGKILL"); } catch { child.kill("SIGKILL"); } } };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    const append = (target: "stdout" | "stderr", chunk: Buffer): void => {
      bytes += chunk.length;
      if (bytes > 8 * 1024 * 1024) { terminate(); return; }
      if (target === "stdout") stdout += chunk.toString("utf8"); else stderr += chunk.toString("utf8");
    };
    child.stdout.on("data", (chunk: Buffer) => append("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => append("stderr", chunk));
    child.once("error", reject);
    child.once("close", (code) => { clearTimeout(timer); resolveResult({ code, stdout, stderr, timedOut }); });
  });
}
async function readChangedFiles(workspace: string): Promise<string[]> {
  const { stdout } = await execFile("git", ["-C", workspace, "status", "--porcelain=v1", "-z", "--untracked-files=all"], { encoding: "utf8", timeout: 10_000 });
  const records = stdout.split("\0");
  const files: string[] = [];
  for (let index = 0; index < records.length; index += 1) {
    const record = records[index] ?? "";
    if (record.length < 4) continue;
    files.push(record.slice(3));
    if (record.slice(0, 2).includes("R") || record.slice(0, 2).includes("C")) {
      const previous = records[index + 1];
      if (previous) files.push(previous);
      index += 1;
    }
  }
  return [...new Set(files)].sort();
}
async function readDiff(workspace: string): Promise<string> {
  const { stdout: tracked } = await execFile("git", ["-C", workspace, "diff", "--no-ext-diff", "--binary", "HEAD", "--"], { encoding: "utf8", timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
  const { stdout: untrackedOutput } = await execFile("git", ["-C", workspace, "ls-files", "--others", "--exclude-standard", "-z"], { encoding: "utf8", timeout: 10_000 });
  const untracked = untrackedOutput.split("\0").filter(Boolean);
  const patches = await Promise.all(untracked.map(async (file) => {
    try {
      const result = await execFile("git", ["-C", workspace, "diff", "--no-index", "--no-ext-diff", "--binary", "--", "/dev/null", file], { encoding: "utf8", timeout: 10_000, maxBuffer: 8 * 1024 * 1024 });
      return result.stdout;
    } catch (error) {
      const candidate = error as NodeJS.ErrnoException & { stdout?: string };
      if (String(candidate.code) === "1" && typeof candidate.stdout === "string") return candidate.stdout;
      throw error;
    }
  }));
  return [tracked, ...patches].filter(Boolean).join("\n");
}
function mapStatus(value: string | undefined, exitCode: number | null): CodingTaskStatus {
  switch (value?.toLowerCase()) {
    case "success": case "succeeded": return exitCode === 0 ? "succeeded" : "failed";
    case "incomplete": case "budget_cap": case "connection_lost": return "incomplete";
    case "permission_fail": case "denied": return "denied";
    case "cancelled": case "canceled": return "cancelled";
    case "failure": case "failed": return "failed";
    default: return "failed";
  }
}
function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
