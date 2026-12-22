import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { GitWorktreeManager } from "../src/integrations/git-worktree.js";
import { TirionAdapter, type CodingTask, type TirionSafetyAttestation } from "../src/integrations/tirion-adapter.js";

const execFile = promisify(execFileCallback);

const help = [
  "Usage: tirion [OPTIONS]", "--prompt <TEXT>", "-C, --cd <DIR>", "--format <FORMAT> result-json",
  "--result-file <FILE>", "--timeout <SECONDS>", "--session-id <ID>",
  "--prompt-permission-mode <MODE> fail-on-ask", "--access-profile <NAME>",
  "--shell-sandbox <MODE> required",
].join("\n");
async function makeFakeTirion(root: string): Promise<string> {
  const binary = join(root, "fake-tirion.mjs");
  await writeFile(binary, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs';\nconst args = process.argv.slice(2);\nif (args.includes('--version')) { console.log('tirion 0.5.0-test'); process.exit(0); }\nif (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }\nconst i = args.indexOf('--result-file');\nif (i < 0 || !args[i + 1]) process.exit(2);\nconst workspaceIndex = args.indexOf('--cd');\nconst workspace = args[workspaceIndex + 1];\nif (workspace) { writeFileSync(workspace + '/manifests/web.yaml', 'apiVersion: v1\\nkind: Service\\nmetadata:\\n  name: web\\n'); writeFileSync(workspace + '/manifests/new.yaml', 'apiVersion: v1\\nkind: ConfigMap\\nmetadata:\\n  name: sample\\n'); }\nwriteFileSync(args[i + 1], JSON.stringify({ outcome: { status: 'success' }, session_id: 'task-session' }));\n`, { mode: 0o700 });
  await chmod(binary, 0o700);
  return binary;
}
function task(workspace: string, promptFile: string): CodingTask {
  return { taskId: "a1", sessionId: "task-session", workspace, promptFile, allowedPaths: ["manifests/web.yaml", "manifests/new.yaml"], timeoutMs: 3_000 };
}
const attestation = (accessProfile: string): TirionSafetyAttestation => ({
  accessProfile, verifiedAt: new Date().toISOString(), shellSandboxMode: "required",
  writesLimitedToWorktree: true, networkDenied: true, privilegedOperationsDenied: true,
});
async function createTaskWorktree(root: string, privateRoot: string): Promise<string> {
  const repository = join(root, "repository");
  await (await import("node:fs/promises")).mkdir(repository);
  await execFile("git", ["-C", repository, "init", "-b", "main"]);
  await execFile("git", ["-C", repository, "config", "user.name", "DriftCourt Tests"]);
  await execFile("git", ["-C", repository, "config", "user.email", "test@example.invalid"]);
  await (await import("node:fs/promises")).mkdir(join(repository, "manifests"));
  await writeFile(join(repository, "manifests", "web.yaml"), "apiVersion: v1\\nkind: Service\\nmetadata:\\n  name: web\\n");
  await execFile("git", ["-C", repository, "add", "manifests/web.yaml"]);
  await execFile("git", ["-C", repository, "commit", "-m", "test fixture baseline"]);
  return (await new GitWorktreeManager(repository, join(privateRoot, "worktrees")).create("a1", "main")).path;
}

test("discovers only the documented Tirion capabilities and blocks without verified host sandbox", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-check-"));
  try {
    const binary = await makeFakeTirion(root);
    const adapter = new TirionAdapter({ binary, privateRoot: join(root, "private"), accessProfile: "driftcourt-task" });
    const check = await adapter.check();
    assert.equal(check.available, true);
    assert.equal(check.safeToRun, false);
    assert.equal(check.capabilities?.version, "0.5.0-test");
    assert.ok(check.warnings.some((warning) => warning.includes("verification attestation")));
    const promptFile = join(root, "task.md");
    await writeFile(promptFile, "Make one safe test edit.\n");
    const result = await adapter.run(task(root, promptFile));
    assert.equal(result.status, "denied");
    assert.equal(result.exitCode, null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("uses a restricted profile, fail-on-ask, and required sandbox when a verified gate is supplied", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-run-"));
  try {
    const binary = await makeFakeTirion(root);
    const privateRoot = join(root, "private");
    const workspace = await createTaskWorktree(root, privateRoot);
    const promptFile = join(privateRoot, "task.md");
    await writeFile(promptFile, "Edit only manifests/web.yaml.\n");
    const adapter = new TirionAdapter({
      binary,
      privateRoot,
      accessProfile: "driftcourt-task",
      safetyAttestation: attestation("driftcourt-task"),
      environment: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
    });
    const result = await adapter.run(task(workspace, promptFile));
    assert.equal(result.status, "succeeded");
    assert.equal(result.exitClassification, "success");
    assert.equal(result.sessionId, "task-session");
    assert.deepEqual(result.changedFiles, ["manifests/new.yaml", "manifests/web.yaml"]);
    assert.match(await readFile(result.diffPath, "utf8"), /new.yaml/);
    assert.match(await readFile(result.diffPath, "utf8"), /kind: ConfigMap/);
    assert.ok(result.resultFilePath);
    assert.equal((await readFile(result.outputPath, "utf8")).trim(), "");
    assert.equal((await readFile(result.resultFilePath!, "utf8")).includes("success"), true);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("unknown result and unsafe task paths never become successful coding results", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-invalid-"));
  try {
    const binary = await makeFakeTirion(root);
    const privateRoot = join(root, "private");
    await (await import("node:fs/promises")).mkdir(privateRoot, { recursive: true });
    const workspace = await createTaskWorktree(root, privateRoot);
    const adapter = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task", safetyAttestation: attestation("driftcourt-task") });
    const promptFile = join(privateRoot, "task.md");
    await writeFile(promptFile, "test\n");
    const invalid = await adapter.run({ ...task(workspace, promptFile), allowedPaths: ["../outside"] });
    assert.equal(invalid.status, "denied");
    assert.equal(invalid.exitCode, null);
  } finally { await rm(root, { recursive: true, force: true }); }
});
