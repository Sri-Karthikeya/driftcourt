import assert from "node:assert/strict";
import test from "node:test";
import { execFile as execFileCallback } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GitWorktreeManager } from "../src/integrations/git-worktree.js";

const execFile = promisify(execFileCallback);
async function git(cwd: string, args: readonly string[]): Promise<void> {
  await execFile("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

test("creates an isolated task branch/worktree idempotently and captures changed paths", async () => {
  const temp = await mkdtemp(join(tmpdir(), "driftcourt-worktree-"));
  const repo = join(temp, "repo");
  const state = join(temp, "private", "worktrees");
  await (await import("node:fs/promises")).mkdir(repo);
  try {
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.name", "DriftCourt Tests"]);
    await git(repo, ["config", "user.email", "test@example.invalid"]);
    await writeFile(join(repo, "web.yaml"), "kind: Deployment\n");
    await git(repo, ["add", "web.yaml"]);
    await git(repo, ["commit", "-m", "fixture baseline"]);
    const manager = new GitWorktreeManager(repo, state);
    const first = await manager.create("abc123", "main");
    assert.equal(first.branch, "driftcourt/abc123");
    assert.equal((await readFile(join(first.path, "web.yaml"), "utf8")).includes("Deployment"), true);
    const repeated = await manager.create("abc123", "main");
    assert.equal(repeated.path, first.path);
    await writeFile(join(first.path, "web.yaml"), "kind: Service\n");
    await writeFile(join(first.path, "new.yaml"), "kind: ConfigMap\n");
    assert.deepEqual(await manager.changedFiles(first), ["new.yaml", "web.yaml"]);
    assert.match(await manager.diff(first), /kind: Service/);
    assert.match(await manager.diff(first), /new.yaml/);
    assert.match(await manager.diff(first), /kind: ConfigMap/);
    assert.match(await manager.readBaseFile(first, "web.yaml"), /kind: Deployment/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("commit and push remain blocked without explicit authorization", async () => {
  const temp = await mkdtemp(join(tmpdir(), "driftcourt-worktree-publish-"));
  const repo = join(temp, "repo");
  await (await import("node:fs/promises")).mkdir(repo);
  try {
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.name", "DriftCourt Tests"]);
    await git(repo, ["config", "user.email", "test@example.invalid"]);
    await writeFile(join(repo, "base.txt"), "baseline\n");
    await git(repo, ["add", "base.txt"]);
    await git(repo, ["commit", "-m", "fixture baseline"]);
    const manager = new GitWorktreeManager(repo, join(temp, "private", "worktrees"));
    const worktree = await manager.create("abc123", "main");
    await writeFile(join(worktree.path, "base.txt"), "edited\n");
    const before = (await execFile("git", ["-C", worktree.path, "rev-parse", "HEAD"], { encoding: "utf8" })).stdout.trim();
    const outcome = await manager.commitAndPush(worktree, ["base.txt"], "abc123");
    const after = (await execFile("git", ["-C", worktree.path, "rev-parse", "HEAD"], { encoding: "utf8" })).stdout.trim();
    assert.equal(outcome.status, "blocked");
    assert.equal(after, before);
    assert.deepEqual(await manager.changedFiles(worktree), ["base.txt"]);
  } finally { await rm(temp, { recursive: true, force: true }); }
});

test("rejects unsafe task IDs, refs, and repository-local private worktree roots", async () => {
  const temp = await mkdtemp(join(tmpdir(), "driftcourt-worktree-reject-"));
  const repo = join(temp, "repo");
  await (await import("node:fs/promises")).mkdir(repo);
  try {
    await git(repo, ["init", "-b", "main"]);
    await git(repo, ["config", "user.name", "DriftCourt Tests"]);
    await git(repo, ["config", "user.email", "test@example.invalid"]);
    await writeFile(join(repo, "base.txt"), "baseline\n");
    await git(repo, ["add", "base.txt"]);
    await git(repo, ["commit", "-m", "fixture baseline"]);
    await assert.rejects(new GitWorktreeManager(repo, join(temp, "inside")).create("../escape", "main"), /taskId/);
    await assert.rejects(new GitWorktreeManager(repo, join(temp, "outside")).create("abc123", "--all"), /baseRef/);
    await assert.rejects(new GitWorktreeManager(repo, join(repo, ".worktrees")).create("abc123", "main"), /separate/);
  } finally { await rm(temp, { recursive: true, force: true }); }
});
