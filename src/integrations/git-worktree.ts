import { execFile as execFileCallback } from "node:child_process";
import { lstat, mkdir, readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCallback);
export interface TaskWorktree {
  readonly taskId: string;
  readonly branch: string;
  readonly repository: string;
  readonly path: string;
  readonly baseCommit: string;
}

/** Manages only local task worktrees. This class deliberately has no commit or push method. */
export class GitWorktreeManager {
  readonly #repository: string;
  readonly #privateRoot: string;
  readonly #git: string;
  readonly #timeoutMs: number;

  constructor(repository: string, privateRoot: string, git = "git", timeoutMs = 20_000) {
    if (!isAbsolute(repository) || !isAbsolute(privateRoot)) throw new Error("repository and worktree root must be absolute paths");
    this.#repository = resolve(repository);
    this.#privateRoot = resolve(privateRoot);
    this.#git = git;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("timeoutMs must be a positive safe integer");
    this.#timeoutMs = timeoutMs;
  }

  async create(taskId: string, baseRef: string): Promise<TaskWorktree> {
    if (!/^[A-Fa-f0-9][A-Fa-f0-9._-]{0,63}$/.test(taskId)) throw new Error("taskId must be a short safe identifier");
    if (!baseRef || baseRef.startsWith("-") || /[\0\r\n]/.test(baseRef)) throw new Error("baseRef is invalid");
    const repository = await realpath(this.#repository);
    await mkdir(this.#privateRoot, { recursive: true, mode: 0o700 });
    const privateRoot = await realpath(this.#privateRoot);
    if (isWithin(repository, privateRoot) || isWithin(privateRoot, repository)) {
      throw new Error("private worktree root must be separate from the monitored repository");
    }
    const branch = `driftcourt/${taskId.toLowerCase()}`;
    await this.#gitRun(repository, ["check-ref-format", "--branch", branch]);
    const baseCommit = (await this.#gitRun(repository, ["rev-parse", "--verify", "--end-of-options", `${baseRef}^{commit}`])).trim();
    if (!/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw new Error("Git returned an invalid base commit");
    const path = join(privateRoot, taskId.toLowerCase());
    const worktrees = await this.#gitRun(repository, ["worktree", "list", "--porcelain"]);
    const registered = parseWorktrees(worktrees).find((entry) => entry.branch === `refs/heads/${branch}`);
    if (registered) {
      if (resolve(registered.path) !== path) throw new Error("task branch is already checked out in another worktree");
      const currentHead = (await this.#gitRun(registered.path, ["rev-parse", "--verify", "HEAD"])).trim();
      return { taskId, branch, repository, path, baseCommit: currentHead };
    }
    try {
      await lstat(path);
      throw new Error("task worktree path already exists but is not registered with Git");
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
    const localBranch = await this.#gitRun(repository, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]).then(() => true, () => false);
    if (localBranch) await this.#gitRun(repository, ["worktree", "add", path, branch]);
    else await this.#gitRun(repository, ["worktree", "add", "-b", branch, path, baseCommit]);
    const actualPath = await realpath(path);
    if (!isWithin(privateRoot, actualPath) || actualPath === privateRoot) throw new Error("created worktree escaped the private worktree root");
    const actualBranch = (await this.#gitRun(actualPath, ["branch", "--show-current"])).trim();
    if (actualBranch !== branch) throw new Error("created worktree checked out the wrong branch");
    const currentHead = (await this.#gitRun(actualPath, ["rev-parse", "--verify", "HEAD"])).trim();
    return { taskId, branch, repository, path: actualPath, baseCommit: currentHead };
  }

  async readBaseFile(worktree: TaskWorktree, file: string): Promise<string> {
    await this.#assertTask(worktree);
    if (!isSafeRelativePath(file) || !/^[a-f0-9]{40,64}$/i.test(worktree.baseCommit)) throw new Error("baseline file request is unsafe");
    return this.#gitRun(worktree.path, ["show", `${worktree.baseCommit}:${file}`]);
  }

  async changedFiles(worktree: TaskWorktree): Promise<readonly string[]> {
    await this.#assertTask(worktree);
    const output = await this.#gitRun(worktree.path, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
    const records = output.split("\0");
    const files: string[] = [];
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index] ?? "";
      if (record.length < 4) continue;
      const status = record.slice(0, 2);
      files.push(record.slice(3));
      if (status.includes("R") || status.includes("C")) {
        const previous = records[index + 1];
        if (previous) files.push(previous);
        index += 1;
      }
    }
    return [...new Set(files)].sort();
  }

  async diff(worktree: TaskWorktree): Promise<string> {
    await this.#assertTask(worktree);
    const tracked = await this.#gitRun(worktree.path, ["diff", "--no-ext-diff", "--binary", "HEAD", "--"]);
    const untracked = (await this.#gitRun(worktree.path, ["ls-files", "--others", "--exclude-standard", "-z"])).split("\0").filter(Boolean);
    const patches = await Promise.all(untracked.map(async (file) => this.#gitRun(worktree.path, ["diff", "--no-index", "--no-ext-diff", "--binary", "--", "/dev/null", file], true)));
    return [tracked, ...patches].filter(Boolean).join("\\n");
  }

  /** Commits and pushes only this task branch, and only after explicit authorization. */
  async commitAndPush(worktree: TaskWorktree, allowedFiles: readonly string[], taskId: string, authorizePublish = false): Promise<Readonly<{ status: "pushed" | "blocked" | "unknown"; headSha?: string; reason?: string }>> {
    if (!authorizePublish) return { status: "blocked", reason: "Git commit and push require explicit live-integration authorization" };
    await this.#assertTask(worktree);
    if (taskId !== worktree.taskId) return { status: "blocked", reason: "task ID does not match the task worktree" };
    const allowed = new Set(allowedFiles);
    if (allowed.size === 0 || allowedFiles.some((file) => !isSafeRelativePath(file))) {
      return { status: "blocked", reason: "allowed files are empty or unsafe" };
    }
    const changed = await this.changedFiles(worktree);
    if (changed.length === 0 || changed.some((file) => !allowed.has(file))) {
      return { status: "blocked", reason: "worktree changes are empty or exceed the task allowlist" };
    }
    try {
      await this.#gitRun(worktree.path, ["add", "--", ...changed.map((file) => `:(literal)${file}`)]);
      const staged = (await this.#gitRun(worktree.path, ["diff", "--cached", "--name-only", "-z"])).split("\\0").filter(Boolean);
      if (staged.length === 0 || staged.some((file) => !allowed.has(file))) {
        return { status: "blocked", reason: "staged changes are empty or exceed the task allowlist" };
      }
      await this.#gitRun(worktree.path, ["diff", "--cached", "--check"]);
      await this.#gitRun(worktree.path, ["commit", "-m", "DriftCourt approved manifest proposal", "-m", `DriftCourt-Task: ${taskId}`]);
      const headSha = (await this.#gitRun(worktree.path, ["rev-parse", "--verify", "HEAD"])).trim();
      if (!/^[a-f0-9]{40,64}$/i.test(headSha)) return { status: "unknown", reason: "commit completed but its SHA could not be verified" };
      await this.#gitRun(worktree.path, ["push", "origin", `refs/heads/${worktree.branch}:refs/heads/${worktree.branch}`]);
      return { status: "pushed", headSha };
    } catch {
      return { status: "unknown", reason: "task branch commit/push state is uncertain; inspect local and remote refs before retrying" };
    }
  }

  async #assertTask(worktree: TaskWorktree): Promise<void> {
    const repository = await realpath(this.#repository);
    const privateRoot = await realpath(this.#privateRoot);
    if (await realpath(worktree.repository) !== repository) throw new Error("worktree belongs to a different repository manager");
    if (!/^[A-Fa-f0-9][A-Fa-f0-9._-]{0,63}$/.test(worktree.taskId) || worktree.branch !== `driftcourt/${worktree.taskId.toLowerCase()}`) {
      throw new Error("worktree task identity is invalid");
    }
    const expectedPath = join(privateRoot, worktree.taskId.toLowerCase());
    if (resolve(worktree.path) !== expectedPath || await realpath(worktree.path) !== expectedPath) {
      throw new Error("worktree is outside the configured private root");
    }
  }

  async #gitRun(cwd: string, args: readonly string[], allowDiffExit = false): Promise<string> {
    try {
      const result = await execFile(this.#git, ["-C", cwd, ...args], {
        encoding: "utf8", timeout: this.#timeoutMs, maxBuffer: 4 * 1024 * 1024,
      });
      return result.stdout;
    } catch (error) {
      const candidate = error as NodeJS.ErrnoException & { stdout?: string };
      if (candidate.code === "ENOENT") throw new Error("Git is not available for task worktree operations");
      if (allowDiffExit && typeof candidate.stdout === "string" && candidate.stdout.length > 0) return candidate.stdout;
      throw new Error("Git task worktree operation failed");
    }
  }
}

function parseWorktrees(output: string): Array<{ path: string; branch?: string }> {
  return output.trim().split("\n\n").filter(Boolean).map((block) => {
    const path = /^worktree (.+)$/m.exec(block)?.[1] ?? "";
    const branch = /^branch (.+)$/m.exec(block)?.[1];
    return { path, ...(branch ? { branch } : {}) };
  });
}
function isSafeRelativePath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && !/^[A-Za-z]:/.test(path) && !path.includes(String.fromCharCode(92)) && !/[\x00-\x1f\x7f]/.test(path) && !path.includes("\\\\") && path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}
function isWithin(root: string, target: string): boolean {
  const rel = relative(root, target);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
