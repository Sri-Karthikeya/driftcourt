import { verifyTirionEvidence } from "./tirion-evidence.js";
import { spawn } from "node:child_process";
import { chmod, lstat, mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep, dirname } from "node:path";
import { homedir } from "node:os";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import { createRedactor, ensurePrivateDir } from "../security.js";
import { validateTaskChanges } from "./task-validation.js";

const execFile = promisify(execFileCallback);
const taskIdSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/).refine((value) => !value.startsWith("sess_"));
const runtimeSessionIdSchema = z.string().regex(/^sess_[a-f0-9]{16}$/);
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
  readonly jsonlFormat: boolean;
  readonly noSubagents: boolean;
  readonly noMemoryAutoSave: boolean;
  readonly timeout: boolean;
  readonly sessionId: boolean;
  readonly permissionMode: boolean;
  readonly accessProfile: boolean;
  readonly shellSandbox: boolean;
  readonly appServerStdio: boolean;
}
export interface TirionAdapterOptions {
  readonly binary?: string;
  readonly privateRoot: string;
  readonly worktreeRoot?: string;
  readonly mainCheckout?: string;
  readonly accessProfile?: string;
  readonly requireShellRecord?: boolean;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}
export interface TirionCheck {
  readonly available: boolean;
  readonly safeToRun: boolean;
  readonly capabilities?: TirionCapabilities;
  readonly warnings: readonly string[];
}
export interface TirionTaskContext {
  readonly taskId: string;
  readonly sessionId: string;
  readonly workspace: string;
}

export class TirionAdapter {
  readonly #binary: string;
  readonly #privateRoot: string;
  readonly #worktreeRoot: string;
  readonly #mainCheckout: string | undefined;
  readonly #accessProfile: string | undefined;
  readonly #requireShellRecord: boolean;
  readonly #environment: Readonly<Record<string, string | undefined>>;

  constructor(options: TirionAdapterOptions) {
    if (!isAbsolute(options.privateRoot)) throw new Error("Tirion privateRoot must be absolute");
    this.#binary = options.binary ?? "tirion";
    this.#privateRoot = resolve(options.privateRoot);
    if (options.worktreeRoot !== undefined && !isAbsolute(options.worktreeRoot)) throw new Error("Tirion worktreeRoot must be absolute");
    this.#worktreeRoot = resolve(options.worktreeRoot ?? options.privateRoot);
    if (options.mainCheckout !== undefined && !isAbsolute(options.mainCheckout)) throw new Error("Tirion mainCheckout must be absolute");
    this.#mainCheckout = options.mainCheckout === undefined ? undefined : resolve(options.mainCheckout);
    this.#accessProfile = options.accessProfile;
    this.#requireShellRecord = options.requireShellRecord ?? false;
    this.#environment = options.environment ?? process.env;
  }

  async discover(): Promise<TirionCapabilities> {
    const versionResult = await runCapture(this.#binary, ["--version"], minimalEnvironment(this.#environment), 5_000);
    const helpResult = await runCapture(this.#binary, ["--help"], minimalEnvironment(this.#environment), 5_000);
    const appServerHelpResult = await runCapture(this.#binary, ["app-server", "--help"], minimalEnvironment(this.#environment), 5_000);
    if (versionResult.code !== 0 || helpResult.code !== 0 || appServerHelpResult.code !== 0) throw new Error("Tirion version or help discovery failed");
    const version = /tirion\s+([^\s]+)/i.exec(versionResult.stdout)?.[1] ?? versionResult.stdout.trim().split(/\s+/)[0] ?? "unknown";
    const help = `${helpResult.stdout}\n${helpResult.stderr}`;
    const appServerHelp = `${appServerHelpResult.stdout}\n${appServerHelpResult.stderr}`;
    const has = (flag: string): boolean => new RegExp(`(?:^|\\s)${escapeRegex(flag)}(?:\\s|$)`, "m").test(help);
    return {
      version,
      prompt: has("--prompt"),
      cd: has("--cd") || has("-C"),
      resultJson: has("--format") && /result-json/.test(help),
      resultFile: has("--result-file"),
      jsonlFormat: has("--format") && /jsonl/.test(help),
      noSubagents: has("--no-subagents"),
      noMemoryAutoSave: has("--no-memory-auto-save"),
      timeout: has("--timeout"),
      sessionId: has("--session-id"),
      permissionMode: has("--prompt-permission-mode") && /fail-on-ask/.test(help),
      accessProfile: has("--access-profile"),
      shellSandbox: has("--shell-sandbox") && /required/.test(help),
      appServerStdio: /(?:^|\s)--stdio(?:\s|$)/m.test(appServerHelp),
    };
  }

  async check(context?: TirionTaskContext): Promise<TirionCheck> {
    let capabilities: TirionCapabilities;
    try { capabilities = await this.discover(); }
    catch { return { available: false, safeToRun: false, warnings: ["Tirion could not be discovered"] }; }
    const missing = Object.entries(capabilities).filter(([key, value]) => key !== "version" && value === false).map(([key]) => key);
    const warnings: string[] = [];
    if (missing.length) warnings.push(`required headless capability missing: ${missing.join(", ")}`);
    const storageOwnershipConflict = await findTirionHomeOwnershipConflict(this.#environment);
    if (storageOwnershipConflict) warnings.push(storageOwnershipConflict);
    let taskContextValid = false;
    let overlapsMain = false;
    if (context && taskIdSchema.safeParse(context.taskId).success && taskIdSchema.safeParse(context.sessionId).success && isAbsolute(context.workspace)) {
      try {
        const [canonicalRoot, canonicalWorkspace] = await Promise.all([realpath(this.#worktreeRoot), realpath(context.workspace)]);
        if (this.#mainCheckout) {
          const canonicalMain = await realpath(this.#mainCheckout).catch(() => this.#mainCheckout!);
          overlapsMain = isWithin(canonicalMain, canonicalWorkspace) || isWithin(canonicalWorkspace, canonicalMain);
        }
        taskContextValid = !overlapsMain && canonicalWorkspace !== canonicalRoot && isWithin(canonicalRoot, canonicalWorkspace) && await isTaskBranchWorkspace(canonicalWorkspace, context.taskId);
      } catch { taskContextValid = false; }
    }
    if (overlapsMain) warnings.push("task clone overlaps the configured main checkout");
    if (!taskContextValid) warnings.push("a valid task ID, session ID, and canonical task-specific Git worktree are required for safety verification");
    if (!this.#accessProfile) warnings.push("an explicit restricted Tirion access profile is required");
    else if (this.#accessProfile !== "driftcourt-task") warnings.push("KESHAVA requires the exact driftcourt-task Tirion access profile");
    if (!capabilities.appServerStdio) warnings.push("installed Tirion lacks the app-server stdio required to keep a session live during verification");
    return { available: true, safeToRun: warnings.length === 0, capabilities, warnings };
  }

  async run(task: CodingTask): Promise<CodingTaskResult> {
    const startedAt = new Date().toISOString();
    const canonicalWorkspace = await realpath(task.workspace).catch(() => undefined);
    const check = canonicalWorkspace
      ? await this.check({ taskId: task.taskId, sessionId: task.sessionId, workspace: canonicalWorkspace })
      : { available: false, safeToRun: false, warnings: ["task worktree cannot be canonicalized"] };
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
    const workspace = canonicalWorkspace;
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
    if ((await Promise.all([resultFilePath, outputPath, diffPath].map(pathExists))).some(Boolean)) {
      return { ...base, status: "incomplete", exitCode: null, exitClassification: "task artifacts already exist; recovery must inspect them before retry", finishedAt: new Date().toISOString(), resultFilePath };
    }
    const safeEnv = minimalEnvironment(this.#environment);
    const redactor = createRedactor();
    const args = [
      "--cd", workspace,
      "--prompt", `@${promptFile}`,
      "--format", "jsonl",
      "--result-file", resultFilePath,
      "--timeout", String(Math.ceil(task.timeoutMs / 1_000)),
      "--prompt-permission-mode", "fail-on-ask",
      "--access-profile", this.#accessProfile!,
      "--shell-sandbox", "required",
      "--no-subagents",
      "--no-memory-auto-save",
    ];
    let processResult: ProcessResult;
    try {
      processResult = await runChild(this.#binary, args, safeEnv, task.timeoutMs, workspace);
    } catch {
      return { ...base, status: "unavailable", exitCode: null, exitClassification: "Tirion could not start", finishedAt: new Date().toISOString() };
    }
    const output = redactor(`${processResult.stdout}\n${processResult.stderr}`);
    await writeFile(outputPath, output, { mode: 0o600 });
    await chmod(outputPath, 0o600);
    let gitReadError: string | undefined;
    const changedFiles = await readChangedFiles(workspace).catch(() => { gitReadError = "changed files could not be read from task clone"; return [] as string[]; });
    const diff = await readDiff(workspace).catch(() => { gitReadError ??= "diff could not be read from task clone"; return ""; });
    const validation = await validateTaskChanges(workspace, task.allowedPaths, changedFiles);
    await writeFile(diffPath, redactor(diff), { mode: 0o600 });
    await chmod(diffPath, 0o600);
    if (processResult.timedOut) {
      return { ...base, status: "timeout", exitCode: processResult.code, exitClassification: "Tirion task timed out", changedFiles, finishedAt: new Date().toISOString(), resultFilePath };
    }
    const resultRaw = await readFile(resultFilePath, "utf8").catch(() => undefined);
    if (resultRaw === undefined) {
      return { ...base, status: "failed", exitCode: processResult.code, exitClassification: "Tirion result file is missing", changedFiles, finishedAt: new Date().toISOString() };
    }
    const redactedResult = redactor(resultRaw);
    await writeFile(resultFilePath, redactedResult, { mode: 0o600 });
    await chmod(resultFilePath, 0o600);
    let parsed: z.infer<typeof taskResultFileSchema>;
    try {
      const json: unknown = JSON.parse(redactedResult);
      parsed = taskResultFileSchema.parse(json);
    } catch {
      return { ...base, status: "failed", exitCode: processResult.code, exitClassification: "Tirion result file is malformed", changedFiles, finishedAt: new Date().toISOString(), resultFilePath };
    }
    const classification = parsed.outcome?.status ?? parsed.exit_classification;
    const reportedStatus = mapStatus(classification, processResult.code);
    const headerSession = streamSessionId(processResult.stdout);
    const resultSession = parsed.session_id;
    const sessionConflict = headerSession !== undefined && resultSession !== undefined && headerSession !== resultSession;
    const runtimeSession = runtimeSessionIdSchema.safeParse(headerSession ?? resultSession);
    if (reportedStatus === "cancelled") {
      return {
        ...base, sessionId: runtimeSession.success ? runtimeSession.data : task.sessionId, status: "cancelled", exitCode: processResult.code,
        exitClassification: classification ?? "cancelled", changedFiles, finishedAt: new Date().toISOString(), resultFilePath,
        ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
      };
    }
    const statePath = await findWorkspaceStatePath(this.#binary, workspace, safeEnv).catch(() => undefined);
    const taskEvidence = sessionConflict
      ? ["Tirion stream header session ID does not match result file session ID"]
      : !runtimeSession.success
        ? ["Tirion result has no valid runtime session ID"]
        : !statePath
          ? ["Tirion state_path for the task clone could not be verified"]
          : await verifyTirionEvidence({
              statePath, sessionId: runtimeSession.data, workspace,
              ...(this.#mainCheckout ? { mainCheckout: this.#mainCheckout } : {}),
              requireShellRecord: this.#requireShellRecord,
            });
    const status = taskEvidence.length ? "failed"
      : reportedStatus === "succeeded" && (gitReadError !== undefined || !validation.ok) ? "failed"
        : reportedStatus;
    const exitClassification = taskEvidence.length
      ? `Tirion evidence failed: ${taskEvidence.join("; ")}`
      : reportedStatus === "succeeded" && gitReadError !== undefined
        ? gitReadError
        : !validation.ok && reportedStatus === "succeeded"
          ? `Tirion task validation failed: ${validation.errors.join("; ")}`
          : classification;
    return {
      ...base, sessionId: runtimeSession.success ? runtimeSession.data : task.sessionId, status, exitCode: processResult.code,
      ...(exitClassification ? { exitClassification: redactor(exitClassification) } : {}), changedFiles,
      finishedAt: new Date().toISOString(), resultFilePath,
      ...(parsed.usage !== undefined ? { usage: parsed.usage } : {}),
    };
  }
}

export async function findTirionHomeOwnershipConflict(
  environment: Readonly<Record<string, string | undefined>>,
  inspect: (path: string) => Promise<{ uid: number; mode: number }> = stat,
  uid: number | undefined = process.getuid?.(),
): Promise<string | undefined> {
  if (uid === undefined) return undefined;
  const configuredHome = environment.TIRION_HOME ?? join(environment.HOME ?? homedir(), ".tirion");
  if (!isAbsolute(configuredHome)) return "TIRION_HOME is not absolute; Tirion headless startup is unsafe";
  let current = resolve(configuredHome);
  while (true) {
    try {
      const owner = await inspect(current);
      const isFilesystemRoot = current === dirname(current);
      const stickyDirectory = (owner.mode & 0o1000) !== 0;
      const anyWritePermission = (owner.mode & 0o222) !== 0;
      if (!isFilesystemRoot && owner.uid !== uid && owner.uid !== 0 && anyWritePermission && !stickyDirectory) {
        return `Tirion storage path ${current} has a replaceable ancestor owned by uid ${owner.uid}, not current uid ${uid}; start KESHAVA outside the enclosing Tirion shell sandbox`;
      }
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        return `Tirion storage ownership could not be verified at ${current}; headless startup is unsafe`;
      }
    }
    const parent = dirname(current);
    if (parent === current) return undefined;
    current = parent;
  }
}

async function findWorkspaceStatePath(binary: string, workspace: string, environment: NodeJS.ProcessEnv): Promise<string | undefined> {
  const listed = await runCapture(binary, ["workspaces", "list", "--json"], environment, 5_000, workspace);
  if (listed.code !== 0) return undefined;
  try {
    const envelope = JSON.parse(listed.stdout) as { data?: unknown };
    if (!Array.isArray(envelope.data)) return undefined;
    for (const entry of envelope.data) {
      if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
      const record = entry as Record<string, unknown>;
      const paths = record.paths;
      if (Array.isArray(paths) && typeof record.state_path === "string" && isAbsolute(record.state_path)) {
        if (paths.includes(workspace)) return record.state_path;
        for (const candidate of paths) {
          if (typeof candidate !== "string" || !isAbsolute(candidate)) continue;
          const resolved = await realpath(candidate).catch(() => undefined);
          if (resolved === workspace) return record.state_path;
        }
      }
    }
  } catch { return undefined; }
  return undefined;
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
function runCapture(binary: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number, cwd?: string): Promise<ProcessResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(binary, [...args], { ...(cwd ? { cwd } : {}), env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", (code) => { clearTimeout(timer); resolveResult({ code, stdout, stderr, timedOut: false }); });
  });
}
function runChild(binary: string, args: readonly string[], env: NodeJS.ProcessEnv, timeoutMs: number, cwd: string): Promise<ProcessResult> {
  return new Promise((resolveResult, reject) => {
    const child = spawn(binary, [...args], { cwd, env, stdio: ["ignore", "pipe", "pipe"], detached: process.platform !== "win32" });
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
  return [...new Set(files)].sort((a, b) => Number(a > b) - Number(a < b));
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
function streamSessionId(stdout: string): string | undefined {
  for (const line of stdout.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const event = JSON.parse(trimmed) as { type?: unknown; session_id?: unknown; data?: { session_id?: unknown } };
      if (event.type !== "stream_header") continue;
      if (typeof event.data?.session_id === "string") return event.data.session_id;
      if (typeof event.session_id === "string") return event.session_id;
    } catch { continue; }
  }
  return undefined;
}
function mapStatus(value: string | undefined, exitCode: number | null): CodingTaskStatus {
  switch (value?.toLowerCase()) {
    case "success": case "succeeded": case "completed": return exitCode === 0 ? "succeeded" : "failed";
    case "incomplete": case "budget_cap": case "connection_lost": return "incomplete";
    case "permission_fail": case "denied": return "denied";
    case "cancelled": case "canceled": return "cancelled";
    case "failure": case "failed": return "failed";
    default: return "failed";
  }
}
function escapeRegex(value: string): string { return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
