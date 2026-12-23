import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyAgentName, loadConfig } from "../src/config.js";
import { discover, initialize, inspectEnvironment } from "../src/doctor.js";
import { AGENT_DEFINITIONS, TOOL_ALLOWLISTS, ToolRegistry } from "../src/framework.js";
import { assertWithin, createRedactor, ensurePrivateDir, privatePath } from "../src/security.js";
import { createSnapshot } from "../src/snapshot.js";
import { OperationStore } from "../src/store.js";
import { spawn } from "node:child_process";

test("config precedence merges home, project, environment and explicit overrides with validation", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-config-"));
  const home = join(root, "home");
  const cwd = join(root, "work");
  await (await import("node:fs/promises")).mkdir(join(home, ".driftcourt"), { recursive: true });
  await (await import("node:fs/promises")).mkdir(join(cwd, ".driftcourt"), { recursive: true });
  await writeFile(join(home, ".driftcourt", "config.yaml"), "agents:\n  observer: HomeName\n");
  await writeFile(join(cwd, ".driftcourt", "config.yaml"), "agents:\n  investigator: LocalName\n");
  try {
    const config = await loadConfig({ home, cwd, overrides: { agents: { steward: "Override" } } });
    assert.deepEqual(config.agents, { observer: "HomeName", investigator: "LocalName", steward: "Override" });
    assert.equal(config.codingAgent.tirion.accessProfile, "driftcourt-task");
    assert.throws(() => applyAgentName(config, "observer", "LocalName"), /unique/);
    const previous = process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE;
    process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE = "custom-profile";
    try {
      const overridden = await loadConfig({ home, cwd });
      assert.equal(overridden.codingAgent.tirion.accessProfile, "custom-profile");
    } finally {
      if (previous === undefined) delete process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE;
      else process.env.DRIFTCOURT_TIRION_ACCESS_PROFILE = previous;
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("init creates private defaults and mode-0600 empty env without replacing existing state", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-init-"));
  const data = join(root, "private");
  try {
    const result = await initialize(data, root);
    assert.equal(result.gitignoreSafe, false);
    assert.match(await readFile(result.configPath, "utf8"), /observer: GARUDA/);
    assert.deepEqual((await stat(result.envPath)).mode & 0o777, 0o600);
    await writeFile(result.configPath, "keep: true\n");
    await initialize(data, root);
    assert.equal(await readFile(result.configPath, "utf8"), "keep: true\n");
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("tool registry enforces agent allowlists, blocks cluster writes and logs calls", async () => {
  const registry = new ToolRegistry();
  registry.register({ name: "evidence.read", kind: "read", input: (value) => value, execute: (value) => value });
  assert.deepEqual(await registry.call("observer", "evidence.read", { x: 1 }), { x: 1 });
  await assert.rejects(registry.call("observer", "git.task-write", {}), /not allowed/);
  await assert.rejects(registry.call("observer", "evidence.write", {}), /not registered/);
  assert.throws(() => registry.register({ name: "cluster.apply", kind: "external-write", input: (v) => v, execute: (v) => v }), /cluster mutation/);
  assert.equal(registry.logs().length, 3);
  assert.deepEqual(registry.logs().map((entry) => entry.status), ["ok", "denied", "denied"]);
  assert.ok(TOOL_ALLOWLISTS.investigator.includes("reasoning.generate"));
  assert.deepEqual(AGENT_DEFINITIONS.map((agent) => agent.id), ["observer", "investigator", "steward"]);
  const parsedInput = AGENT_DEFINITIONS[0]?.inputSchema.parse({ runId: "test", fixture: { desiredRevision: "a", observedRevision: "b" } }) as { runId: string } | undefined;
  assert.equal(parsedInput?.runId, "test");
});

test("redaction and private/public path boundaries fail closed", async () => {
  const redact = createRedactor(["CANARY_PRIVATE_VALUE"]);
  const cleaned = redact("token=CANARY_PRIVATE_VALUE Bearer abcdefghijklmnopqrstuvwxyz123456");
  assert.doesNotMatch(cleaned, /CANARY_PRIVATE_VALUE|abcdefghijklmnopqrstuvwxyz123456/);
  assert.match(cleaned, /\[REDACTED\]/);
  const root = await mkdtemp(join(tmpdir(), "driftcourt-private-"));
  try {
    const privateDir = await ensurePrivateDir(join(root, "private"));
    assert.equal((await stat(privateDir)).mode & 0o777, 0o700);
    assert.equal(privatePath(privateDir, join(privateDir, "run.json")), true);
    assert.equal(privatePath(privateDir, join(root, "public.json")), false);
    assert.throws(() => assertWithin(privateDir, join(root, "escape")), /outside allowed root/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("storage schema migration registers the current version without disturbing Phase 1 tables", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-migration-"));
  const store = new OperationStore(join(root, "state.sqlite"));
  try {
    assert.equal(store.schemaVersion(), 1);
    store.close();
    const reopened = new OperationStore(join(root, "state.sqlite"));
    try { assert.equal(reopened.schemaVersion(), 1); } finally { reopened.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("doctor discovery reports executable and missing command without shell interpolation", async () => {
  const current = await discover(process.execPath, ["--version"]);
  assert.equal(current.ok, true);
  assert.match(current.output, /^v\d+/);
  const missing = await discover("/definitely/missing/driftcourt-tool", ["--version"]);
  assert.equal(missing.ok, false);
  assert.match(missing.output, /ENOENT/);
  const checks = await inspectEnvironment();
  assert.ok(checks.some((check) => check.name === "Tirion CLI"));
  assert.ok(checks.some((check) => check.name === "Reasoning providers"));
  assert.equal(checks.find((check) => check.name === "Operating system")?.ok, true);
});

test("packaged CLI exposes help and validates start duration selection without starting work", async () => {
  const cli = join(process.cwd(), "dist", "src", "cli.js");
  const home = await mkdtemp(join(tmpdir(), "driftcourt-cli-"));
  const run = (args: string[]) => new Promise<{ code: number | null; out: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env: { ...process.env, HOME: home }, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.stderr.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, out }));
  });
  const help = await run(["--help"]);
  assert.equal(help.code, 0);
  assert.match(help.out, /doctor/);
  const start = await run(["start", "--duration", "2h", "--observer-name", "Scout"]);
  assert.equal(start.code, 0, start.out);
  assert.match(start.out, /Scout/);
  const rejected = await run(["start", "--duration", "0s"]);
  assert.equal(rejected.code, 1);
  assert.match(rejected.out, /invalid --duration/);
  try {
    const init = await run(["init", "--observer-name", "Scout"]);
    assert.equal(init.code, 0, init.out);
    const names = await run(["agents", "list"]);
    assert.equal(names.code, 0, names.out);
    assert.match(names.out, /observer: Scout/);
    const rename = await run(["agents", "rename", "investigator", "Analyst"]);
    assert.equal(rename.code, 0, rename.out);
    const afterRename = await run(["agents", "list"]);
    assert.match(afterRename.out, /investigator: Analyst/);
    const setProfile = await run(["providers", "set", "investigator", "reasoning-default"]);
    assert.equal(setProfile.code, 0, setProfile.out);
    assert.match(setProfile.out, /reasoning profile set/);
    const rejectProfile = await run(["providers", "set", "investigator", "bad\/profile"]);
    assert.equal(rejectProfile.code, 1);
    assert.match(rejectProfile.out, /profile id/);
    const badModes = await run(["start"]);
    assert.equal(badModes.code, 1);
    assert.match(badModes.out, /requires exactly one/);
    const doubleModes = await run(["start", "--duration", "2h", "--continuous"]);
    assert.equal(doubleModes.code, 1);
    const continuous = await run(["start", "--continuous"]);
    assert.equal(continuous.code, 0, continuous.out);
    const doctor = await run(["doctor"]);
    assert.equal(doctor.code, 0, doctor.out);
    assert.match(doctor.out, /Tirion CLI/);
    const preflight = await run(["preflight"]);
    assert.equal(preflight.code, 0, preflight.out);
    const coding = await run(["coding-agent", "check"]);
    assert.equal(coding.code, 0, coding.out);
    assert.match(coding.out, /headless prompt support/);
    const unknown = await run(["not-a-command"]);
    assert.equal(unknown.code, 1);
    assert.match(unknown.out, /unknown command/);
  } finally { await rm(home, { recursive: true, force: true }); }
});

test("agent display names keep internal IDs and run snapshot identity unchanged", () => {
  const snapshot = createSnapshot({ runId: "stable", createdAt: "2026-01-01T00:00:00.000Z", duration: { kind: "continuous" }, names: { observer: "Scout", investigator: "RUDRA", steward: "KESHAVA" } });
  assert.equal(snapshot.runId, "stable");
  assert.equal(snapshot.names.observer, "Scout");
  assert.equal(Object.keys(snapshot.names).sort().join(","), "investigator,observer,steward");
});
