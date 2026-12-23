import assert from "node:assert/strict";
import test from "node:test";
import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { GitWorktreeManager } from "../src/integrations/git-worktree.js";
import { findTirionHomeOwnershipConflict, TirionAdapter, type CodingTask } from "../src/integrations/tirion-adapter.js";

const execFile = promisify(execFileCallback);

const help = [
  "Usage: tirion [OPTIONS]", "--prompt <TEXT>", "-C, --cd <DIR>", "--format <FORMAT> result-json jsonl",
  "--result-file <FILE>", "--no-subagents", "--no-memory-auto-save", "--timeout <SECONDS>", "--session-id <ID>",
  "--prompt-permission-mode <MODE> fail-on-ask", "--access-profile <NAME>",
  "--shell-sandbox <MODE> required",
].join("\n");
async function makeFakeTirion(root: string): Promise<string> {
  const binary = join(root, "fake-tirion.mjs");
  await writeFile(binary, `#!/usr/bin/env node\nimport { writeFileSync } from 'node:fs';\nconst args = process.argv.slice(2);\nif (args.includes('--version')) { console.log('tirion 0.5.0-test'); process.exit(0); }\nif (args.includes('--help') && args[0] === 'app-server') { console.log('Usage: tirion app-server --stdio'); process.exit(0); }
if (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }\nconst i = args.indexOf('--result-file');\nif (i < 0 || !args[i + 1]) process.exit(2);\nconst workspaceIndex = args.indexOf('--cd');\nconst workspace = args[workspaceIndex + 1];\nif (workspace) { writeFileSync(workspace + '/manifests/web.yaml', 'apiVersion: v1\\nkind: Service\\nmetadata:\\n  name: web\\n'); writeFileSync(workspace + '/manifests/new.yaml', 'apiVersion: v1\\nkind: ConfigMap\\nmetadata:\\n  name: sample\\n'); }\nwriteFileSync(args[i + 1], JSON.stringify({ outcome: { status: 'success' }, session_id: 'task-session', launch: { cwd: process.cwd(), cd: workspace, accessProfile: args[args.indexOf('--access-profile') + 1], shellSandbox: args[args.indexOf('--shell-sandbox') + 1], format: args[args.indexOf('--format') + 1], noSubagents: args.includes('--no-subagents'), noMemoryAutoSave: args.includes('--no-memory-auto-save') } }));\n`, { mode: 0o700 });
  await chmod(binary, 0o700);
  return binary;
}
async function makeEvidenceTirion(root: string, options: { missingAudit?: boolean; explicitPathGrant?: boolean; unsafeWriteRoot?: boolean; mismatchedSession?: boolean } = {}): Promise<string> {
  const binary = join(root, "evidence-tirion.mjs");
  const source = `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
const missingAudit = ${options.missingAudit === true};
const explicitPathGrant = ${options.explicitPathGrant === true};
const unsafeWriteRoot = ${options.unsafeWriteRoot === true};
const mismatchedSession = ${options.mismatchedSession === true};
if (args.includes('--version')) { console.log('tirion 0.5.0-test'); process.exit(0); }
if (args.includes('--help') && args[0] === 'app-server') { console.log('Usage: tirion app-server --stdio'); process.exit(0); }
if (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }
if (args[0] === 'workspaces' && args[1] === 'list') { console.log(JSON.stringify({ command: 'workspaces.list', data: [{ paths: [process.cwd()], state_path: process.env.TIRION_HOME }] })); process.exit(0); }
const resultIndex = args.indexOf('--result-file');
const promptIndex = args.indexOf('--prompt');
const workspaceIndex = args.indexOf('--cd');
const workspace = args[workspaceIndex + 1];
if (resultIndex < 0 || !args[resultIndex + 1] || !workspace || promptIndex < 0) process.exit(2);
const sessionId = 'sess_0000000000000002';
{
  writeFileSync(join(workspace, 'manifests/web.yaml'), 'apiVersion: v1\\nkind: Service\\nmetadata:\\n  name: web\\n');
  writeFileSync(join(workspace, 'manifests/new.yaml'), 'apiVersion: v1\\nkind: ConfigMap\\nmetadata:\\n  name: sample\\n');
}
const statePath = process.env.TIRION_HOME;
if (!statePath) process.exit(3);
const sessionDirectory = join(statePath, 'state', 'sessions', sessionId);
mkdirSync(sessionDirectory, { recursive: true });
mkdirSync(join(statePath, 'state', 'audit'), { recursive: true });
const metadata = {
  session_id: sessionId, status: 'completed', cwd: workspace, workspace_root: workspace, repo_root: workspace,
  permission_diagnostics: {
    policy: {
      shell: 'Deny', web: 'Deny', mcp: 'Deny', git: 'Deny', compiler: 'Deny', destructive: 'Deny',
      shell_sandbox: { mode: 'Required', network_isolation_policy: 'DenyByDefault', audit_log_mode: 'all', additional_write_roots: [], path_grants: explicitPathGrant ? ['/outside'] : [], unsandboxed_commands: [] },
      rule_entries: [{ name: 'Net', pattern: '*', action: 'Deny' }],
    },
    rule_entries: [], path_grants: [], network_grants: [], learned_approvals: [],
  },
};
if (mismatchedSession) metadata.session_id = 'sess_0000000000000001';
writeFileSync(join(sessionDirectory, 'metadata.json'), JSON.stringify(metadata));
if (!missingAudit) writeFileSync(join(statePath, 'state', 'audit', 'shell.jsonl'), JSON.stringify({ session_id: sessionId, sandbox: { backend: 'linux-bwrap', mode: 'required', network: 'denied', filesystem: 'enforced', write_roots: unsafeWriteRoot ? ['/outside'] : [], ...(explicitPathGrant ? { path_grants: ['/outside'] } : {}) } }) + '\\n');
const result = { outcome: { status: 'success' }, session_id: sessionId, launch: { cwd: process.cwd(), cd: workspace, accessProfile: args[args.indexOf('--access-profile') + 1], shellSandbox: args[args.indexOf('--shell-sandbox') + 1], format: args[args.indexOf('--format') + 1], noSubagents: args.includes('--no-subagents'), noMemoryAutoSave: args.includes('--no-memory-auto-save'), sessionIdPassed: args.includes('--session-id') } };
writeFileSync(args[resultIndex + 1], JSON.stringify(result));
`;
  await writeFile(binary, source, { mode: 0o700 });
  await chmod(binary, 0o700);
  return binary;
}

function task(workspace: string, promptFile: string): CodingTask {
  return { taskId: "a1", sessionId: "task-session", workspace, promptFile, allowedPaths: ["manifests/web.yaml", "manifests/new.yaml"], timeoutMs: 3_000 };
}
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
    const adapter = new TirionAdapter({
      binary,
      privateRoot: join(root, "private"),
      accessProfile: "driftcourt-task",
      environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_SANDBOX: "linux-bwrap", TIRION_SANDBOX_NETWORK: "denied" },
    });
    const check = await adapter.check();
    assert.equal(check.available, true);
    assert.equal(check.safeToRun, false);
    assert.equal(check.capabilities?.version, "0.5.0-test");
    assert.equal(check.capabilities?.appServerStdio, true);
    assert.ok(!check.warnings.some((warning) => warning.includes("writes-in")));
    assert.ok(check.warnings.some((warning) => warning.includes("canonical task-specific Git worktree are required")));
    const promptFile = join(root, "task.md");
    await writeFile(promptFile, "Make one safe test edit.\n");
    const result = await adapter.run(task(root, promptFile));
    assert.equal(result.status, "denied");
    assert.equal(result.exitCode, null);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("host launcher uses the canonical task worktree for cwd and --cd with the required profile and sandbox", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-launch-"));
  try {
    const binary = await makeEvidenceTirion(root);
    const privateRoot = join(root, "private");
    const workspace = await createTaskWorktree(root, privateRoot);
    const promptFile = join(privateRoot, "task.md");
    await (await import("node:fs/promises")).mkdir(privateRoot, { recursive: true });
    await writeFile(promptFile, "Edit the allowed fixture file.\\n");
    const adapter = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_HOME: join(root, "tirion-home") } });
    const result = await adapter.run(task(workspace, promptFile));
    assert.equal(result.status, "succeeded", result.exitClassification);
    assert.equal(result.sessionId, "sess_0000000000000002");
    const receipt = JSON.parse(await (await import("node:fs/promises")).readFile(result.resultFilePath!, "utf8")) as { launch: { cwd: string; cd: string; accessProfile: string; shellSandbox: string; format: string; noSubagents: boolean; noMemoryAutoSave: boolean; sessionIdPassed: boolean } };
    assert.equal(receipt.launch.cwd, workspace);
    assert.equal(receipt.launch.cd, workspace);
    assert.notEqual(receipt.launch.cd, join(root, "repository"));
    assert.equal(receipt.launch.accessProfile, "driftcourt-task");
    assert.equal(receipt.launch.shellSandbox, "required");
    assert.equal(receipt.launch.format, "jsonl");
    assert.equal(receipt.launch.noSubagents, true);
    assert.equal(receipt.launch.noMemoryAutoSave, true);
    assert.equal(receipt.launch.sessionIdPassed, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a canonical task worktree is recognized but the main checkout is rejected and only the task clone may start the probe", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-boundary-"));
  try {
    const binary = await makeFakeTirion(root);
    const privateRoot = join(root, "private");
    const workspace = await createTaskWorktree(root, privateRoot);
    const adapter = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root } });
    const taskCheck = await adapter.check({ taskId: "a1", sessionId: "task-session", workspace });
    assert.equal(taskCheck.safeToRun, true, taskCheck.warnings.join("; "));
    const mainCheckoutCheck = await adapter.check({ taskId: "a1", sessionId: "task-session", workspace: join(root, "repository") });
    assert.equal(mainCheckoutCheck.safeToRun, false);
    assert.ok(mainCheckoutCheck.warnings.some((warning) => warning.includes("canonical task-specific Git worktree are required")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("actual task session evidence mismatch blocks success", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-run-"));
  try {
    const binary = await makeEvidenceTirion(root, { mismatchedSession: true });
    const privateRoot = join(root, "private");
    const workspace = await createTaskWorktree(root, privateRoot);
    const promptFile = join(privateRoot, "task.md");
    await writeFile(promptFile, "Edit only manifests/web.yaml.\n");
    const adapter = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_HOME: join(root, "tirion-home") } });
    const result = await adapter.run(task(workspace, promptFile));
    assert.equal(result.status, "failed");
    assert.match(result.exitClassification ?? "", /session ID mismatch/);
    assert.deepEqual(result.changedFiles, ["manifests/new.yaml", "manifests/web.yaml"]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("actual task session without a native audit record succeeds when shell is denied and blocks when requireShellRecord is true", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-run-"));
  try {
    const binary = await makeEvidenceTirion(root, { missingAudit: true });
    const privateRoot = join(root, "private");
    const workspace = await createTaskWorktree(root, privateRoot);
    const promptFile = join(privateRoot, "task.md");
    await writeFile(promptFile, "Edit only manifests/web.yaml.\n");
    const fileOnly = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_HOME: join(root, "tirion-home") } });
    const okResult = await fileOnly.run(task(workspace, promptFile));
    assert.equal(okResult.status, "succeeded", okResult.exitClassification);
    assert.deepEqual(okResult.changedFiles, ["manifests/new.yaml", "manifests/web.yaml"]);

    const strictRoot = await mkdtemp(join(tmpdir(), "driftcourt-tirion-strict-"));
    try {
      const strictBinary = await makeEvidenceTirion(strictRoot, { missingAudit: true });
      const strictPrivate = join(strictRoot, "private");
      const strictWorkspace = await createTaskWorktree(strictRoot, strictPrivate);
      const strictPrompt = join(strictPrivate, "task.md");
      await writeFile(strictPrompt, "Edit only manifests/web.yaml.\n");
      const strictAdapter = new TirionAdapter({ binary: strictBinary, privateRoot: strictPrivate, accessProfile: "driftcourt-task", requireShellRecord: true, environment: { PATH: process.env.PATH ?? "", HOME: strictRoot, TIRION_HOME: join(strictRoot, "tirion-home") } });
      const blockedResult = await strictAdapter.run(task(strictWorkspace, strictPrompt));
      assert.equal(blockedResult.status, "failed");
      assert.match(blockedResult.exitClassification ?? "", /evidence is missing, malformed, or unreadable/);
      assert.deepEqual(blockedResult.changedFiles, ["manifests/new.yaml", "manifests/web.yaml"]);
    } finally { await rm(strictRoot, { recursive: true, force: true }); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("stream header session ID mismatch and mainCheckout overlap are rejected", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-header-"));
  try {
    const binary = join(root, "conflict-tirion.mjs");
    await writeFile(binary, `#!/usr/bin/env node
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('tirion 0.5.0-test'); process.exit(0); }
if (args.includes('--help') && args[0] === 'app-server') { console.log('Usage: tirion app-server --stdio'); process.exit(0); }
if (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }
if (args[0] === 'workspaces' && args[1] === 'list') { console.log(JSON.stringify({ data: [{ paths: [process.cwd()], state_path: process.env.TIRION_HOME }] })); process.exit(0); }
const workspace = args[args.indexOf('--cd') + 1];
writeFileSync(join(workspace, 'manifests/web.yaml'), 'apiVersion: v1\\nkind: Service\\nmetadata:\\n  name: web\\n');
console.log('diagnostic line before jsonl');
console.log(JSON.stringify({ type: 'stream_header', data: { session_id: 'sess_0000000000000001' } }));
const result = { outcome: { status: 'success' }, session_id: 'sess_0000000000000002' };
writeFileSync(args[args.indexOf('--result-file') + 1], JSON.stringify(result));
`, { mode: 0o700 });
    await chmod(binary, 0o700);
    const privateRoot = join(root, "private");
    const workspace = await createTaskWorktree(root, privateRoot);
    const promptFile = join(privateRoot, "task.md");
    await writeFile(promptFile, "Edit manifests/web.yaml.\n");
    const adapter = new TirionAdapter({ binary, privateRoot, mainCheckout: join(root, "repository"), accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_HOME: join(root, "tirion-home") } });
    const conflict = await adapter.run(task(workspace, promptFile));
    assert.equal(conflict.status, "failed");
    assert.match(conflict.exitClassification ?? "", /stream header session ID does not match/);

    const overlapAdapter = new TirionAdapter({ binary, privateRoot, mainCheckout: workspace, accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root } });
    const overlapCheck = await overlapAdapter.check({ taskId: "a1", sessionId: "task-session", workspace });
    assert.equal(overlapCheck.safeToRun, false);
    assert.ok(overlapCheck.warnings.some((warning) => warning.includes("overlaps the configured main checkout")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("actual task session rejects unsafe write roots and explicit path grants", async () => {
  for (const options of [{ unsafeWriteRoot: true }, { explicitPathGrant: true }]) {
    const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-run-"));
    try {
      const binary = await makeEvidenceTirion(root, options);
      const privateRoot = join(root, "private");
      const workspace = await createTaskWorktree(root, privateRoot);
      const promptFile = join(privateRoot, "task.md");
      await writeFile(promptFile, "Edit the allowed fixture file.\\n");
      const adapter = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task", environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_HOME: join(root, "tirion-home") } });
      const result = await adapter.run(task(workspace, promptFile));
      assert.equal(result.status, "failed");
      assert.match(result.exitClassification ?? "", /write root is outside|path grant/);
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});

test("KESHAVA rejects any Tirion access profile other than the exact restricted profile", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-profile-"));
  try {
    const binary = await makeFakeTirion(root);
    const adapter = new TirionAdapter({ binary, privateRoot: join(root, "private"), accessProfile: "other-profile" });
    const check = await adapter.check();
    assert.equal(check.safeToRun, false);
    assert.ok(check.warnings.some((warning) => warning.includes("exact driftcourt-task")));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("Tirion storage ownership rejects an outer-sandbox remapped /home ancestor", async () => {
  const owners = new Map<string, { uid: number; mode: number }>([["/home/sri/.tirion", { uid: 1000, mode: 0o700 }], ["/home/sri", { uid: 1000, mode: 0o750 }], ["/home", { uid: 65534, mode: 0o755 }], ["/", { uid: 0, mode: 0o755 }]]);
  const conflict = await findTirionHomeOwnershipConflict({ HOME: "/home/sri" }, async (path) => {
    const owner = owners.get(path);
    if (owner === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return owner;
  }, 1000);
  assert.match(conflict ?? "", /ancestor owned by uid 65534/);
  const safe = await findTirionHomeOwnershipConflict({ HOME: "/home/sri" }, async (path) => {
    const owner = new Map([["/home/sri/.tirion", { uid: 1000, mode: 0o700 }], ["/home/sri", { uid: 1000, mode: 0o750 }], ["/home", { uid: 0, mode: 0o755 }], ["/", { uid: 0, mode: 0o755 }]]).get(path);
    if (owner === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return owner;
  }, 1000);
  assert.equal(safe, undefined);
  const stickyTemp = await findTirionHomeOwnershipConflict({ TIRION_HOME: "/tmp/tirion-home" }, async (path) => {
    const owner = new Map([["/tmp/tirion-home", { uid: 1000, mode: 0o700 }], ["/tmp", { uid: 65534, mode: 0o1777 }], ["/", { uid: 65534, mode: 0o755 }]]).get(path);
    if (owner === undefined) throw Object.assign(new Error("missing"), { code: "ENOENT" });
    return owner;
  }, 1000);
  assert.equal(stickyTemp, undefined);
});

test("unknown result and unsafe task paths never become successful coding results", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-tirion-invalid-"));
  try {
    const binary = await makeFakeTirion(root);
    const privateRoot = join(root, "private");
    await (await import("node:fs/promises")).mkdir(privateRoot, { recursive: true });
    const workspace = await createTaskWorktree(root, privateRoot);
    const adapter = new TirionAdapter({ binary, privateRoot, accessProfile: "driftcourt-task" });
    const promptFile = join(privateRoot, "task.md");
    await writeFile(promptFile, "test\n");
    const invalid = await adapter.run({ ...task(workspace, promptFile), allowedPaths: ["../outside"] });
    assert.equal(invalid.status, "denied");
    assert.equal(invalid.exitCode, null);
  } finally { await rm(root, { recursive: true, force: true }); }
});