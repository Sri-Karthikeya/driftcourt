import assert from "node:assert/strict";
import test from "node:test";
import { execFile as execFileCallback } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { StewardTask } from "../src/agents/investigator.js";
import { DEFAULT_POLICY } from "../src/engine/policy.js";
import { GitWorktreeManager } from "../src/integrations/git-worktree.js";
import { KeshavaWorkflow, type KeshavaDraftPrPort, type KeshavaPublisher, type KeshavaSonarGatePort } from "../src/integrations/keshava.js";
import { KeshavaManifestValidator } from "../src/integrations/keshava-validation.js";
import { TirionAdapter } from "../src/integrations/tirion-adapter.js";
import { StewardLedger } from "../src/storage/steward-ledger.js";
import { VerdictStore } from "../src/storage/verdict-store.js";
import type { StoredFinding } from "../src/storage/observer-store.js";

const execFile = promisify(execFileCallback);

const help = [
  "Usage: tirion [OPTIONS]",
  "--prompt <TEXT>",
  "-C, --cd <DIR>",
  "--format <FORMAT> result-json jsonl",
  "--result-file <FILE>",
  "--no-subagents",
  "--no-memory-auto-save",
  "--timeout <SECONDS>",
  "--session-id <ID>",
  "--prompt-permission-mode <MODE> fail-on-ask",
  "--access-profile <NAME>",
  "--shell-sandbox <MODE> required",
].join("\n");

test("Phase 5 end-to-end: real clone, file-only Tirion evidence, semantic validation, draft PR, Sonar gate, and idempotent replay", async () => {
  const root = await mkdtemp(join(tmpdir(), "driftcourt-phase5-e2e-"));
  const repo = join(root, "repository");
  const privateRoot = join(root, "private");
  const worktreeRoot = join(privateRoot, "worktrees");
  const tirionHome = join(root, "tirion-home");
  await mkdir(join(repo, "k8s"), { recursive: true });
  await mkdir(privateRoot, { recursive: true });
  await writeFile(
    join(repo, "k8s", "web.yaml"),
    "apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: web\n  namespace: app\nspec:\n  replicas: 2\n",
  );
  await execFile("git", ["-C", repo, "init", "-b", "main"]);
  await execFile("git", ["-C", repo, "config", "user.name", "DriftCourt Tests"]);
  await execFile("git", ["-C", repo, "config", "user.email", "test@example.invalid"]);
  await execFile("git", ["-C", repo, "add", "k8s/web.yaml"]);
  await execFile("git", ["-C", repo, "commit", "-m", "baseline manifest"]);

  const fakeTirion = join(root, "tirion-e2e.mjs");
  await writeFile(fakeTirion, `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('tirion 0.5.0-e2e'); process.exit(0); }
if (args.includes('--help') && args[0] === 'app-server') { console.log('Usage: tirion app-server --stdio'); process.exit(0); }
if (args.includes('--help')) { console.log(${JSON.stringify(help)}); process.exit(0); }
if (args[0] === 'workspaces' && args[1] === 'list') {
  console.log(JSON.stringify({ data: [{ paths: [process.cwd()], state_path: process.env.TIRION_HOME }] }));
  process.exit(0);
}
const workspace = args[args.indexOf('--cd') + 1];
const resultFile = args[args.indexOf('--result-file') + 1];
const sessionId = 'sess_0123456789abcdef';
const target = join(workspace, 'k8s', 'web.yaml');
writeFileSync(target, readFileSync(target, 'utf8').replace('replicas: 2', 'replicas: 3'));
const sessionDir = join(process.env.TIRION_HOME, 'state', 'sessions', sessionId);
mkdirSync(sessionDir, { recursive: true });
writeFileSync(join(sessionDir, 'metadata.json'), JSON.stringify({
  session_id: sessionId,
  status: 'completed',
  cwd: workspace,
  workspace_root: workspace,
  repo_root: workspace,
  permission_diagnostics: {
    policy: {
      shell: 'Deny', web: 'Deny', mcp: 'Deny', git: 'Deny', compiler: 'Deny', destructive: 'Deny',
      shell_sandbox: { mode: 'Required', network_isolation_policy: 'DenyByDefault', audit_log_mode: 'all', additional_write_roots: [], path_grants: [], unsandboxed_commands: [] },
      rule_entries: [{ name: 'Net', pattern: '*', action: 'Deny' }],
    },
    rule_entries: [], path_grants: [], network_grants: [], learned_approvals: [],
  },
}));
console.log('startup note before stream');
console.log(JSON.stringify({ type: 'stream_header', data: { session_id: sessionId } }));
writeFileSync(resultFile, JSON.stringify({ outcome: { status: 'success' }, session_id: sessionId }));
`, { mode: 0o700 });
  await chmod(fakeTirion, 0o700);

  const verdicts = new VerdictStore(join(privateRoot, "verdicts.sqlite"));
  const ledger = new StewardLedger(join(privateRoot, "steward.sqlite"));
  try {
    const task: StewardTask = {
      protocol: "driftcourt/steward-task/v1",
      taskId: "b".repeat(64),
      findingId: "finding-e2e",
      verdictRef: "finding-e2e:v1",
      resource: { kind: "Deployment", namespace: "app", name: "web" },
      fieldPath: "spec.replicas",
      targetValue: 3,
      previousValue: 2,
      allowedFiles: ["k8s/web.yaml"],
      evidenceRefs: ["finding:finding-e2e:v1"],
      idempotencyKey: "b".repeat(64),
      createdAt: "2026-12-23T00:00:00.000Z",
    };
    const sourceFinding: StoredFinding = {
      identityKey: "cluster|Deployment|app|web|spec.replicas",
      findingId: "finding-e2e",
      runId: "run-e2e",
      observedAt: task.createdAt,
      clusterId: "cluster-e2e",
      kind: "Deployment",
      namespace: "app",
      name: "web",
      fieldPath: "spec.replicas",
      changeClass: "FIELD",
      manifestFile: "k8s/web.yaml",
      desiredHash: "old",
      liveHash: "new",
      desiredRedacted: 2,
      liveRedacted: 3,
      managedFields: [],
      changeReason: "approved hotfix",
      ownershipMatches: [],
      humanActor: "UNKNOWN",
      git: { commitSha: "base", recentCommits: [] },
      health: { status: "UNKNOWN" },
      policyResults: [],
      version: 1,
      occurrences: 1,
      firstSeenAt: task.createdAt,
      lastSeenAt: task.createdAt,
    };
    verdicts.record({
      protocol: "driftcourt/investigator-verdict/v1",
      runId: "run-e2e",
      findingId: task.findingId,
      version: 1,
      verdict: "ADOPT_CANDIDATE",
      allowedVerdicts: ["ADOPT_CANDIDATE"],
      confidence: 1,
      evidenceUsed: [...task.evidenceRefs],
      evidenceMissing: [],
      policyResults: [],
      explanation: "approved hotfix",
      recommendedNextStep: "preserve",
      humanActor: "owner",
      requiresHumanApproval: true,
      reasoning: { profile: "deterministic", status: "ok" },
      warnings: [],
      createdAt: task.createdAt,
      stewardTask: task,
    });

    const worktrees = new GitWorktreeManager(repo, worktreeRoot);
    const agent = new TirionAdapter({
      binary: fakeTirion,
      privateRoot,
      worktreeRoot,
      mainCheckout: repo,
      accessProfile: "driftcourt-task",
      environment: { PATH: process.env.PATH ?? "", HOME: root, TIRION_HOME: tirionHome },
    });
    const semanticValidator = new KeshavaManifestValidator({
      findings: { findings: () => [sourceFinding] },
      policy: DEFAULT_POLICY,
      baseFiles: worktrees,
      kube: {
        async listResources() {
          return { items: [{ apiVersion: "apps/v1", kind: "Deployment", metadata: { name: "web", namespace: "app" }, spec: { replicas: 3 } }] };
        },
      },
    });
    let publishCalls = 0;
    let prCalls = 0;
    let gateCalls = 0;
    const publisher: KeshavaPublisher = {
      async commitAndPush() { publishCalls += 1; return { status: "pushed", headSha: "c".repeat(40) }; },
    };
    const draftPr: KeshavaDraftPrPort = {
      async createOrFindDraft() { prCalls += 1; return { status: "created_draft", branch: `driftcourt/${task.taskId}`, base: "main", url: "https://github.com/Sri-Karthikeya/driftcourt/pull/7" }; },
    };
    const sonarGate: KeshavaSonarGatePort = {
      async readPullRequestGate() { gateCalls += 1; return { status: "PASSED", projectKey: "Sri-Karthikeya_driftcourt", pullRequest: "7", checkedAt: task.createdAt }; },
    };

    const workflow = new KeshavaWorkflow({
      verdicts, ledger, worktrees, agent, semanticValidator, publisher, draftPr, sonarGate,
      privateRoot, worktreeRoot, baseRef: "main",
      owner: "Sri-Karthikeya", repository: "driftcourt", projectKey: "Sri-Karthikeya_driftcourt",
      prTitle: "Preserve approved replicas hotfix", rollbackNote: "Revert the commit.", agentDisplayName: "KESHAVA",
      authorizePublish: true, authorizeDraftPr: true, gateTimeoutMs: 1, gatePollMs: 1, sleep: async () => undefined,
    });

    const outcome = await workflow.run(task);
    assert.equal(outcome.status, "READY_FOR_REVIEW", JSON.stringify(outcome));
    assert.equal(outcome.prUrl, "https://github.com/Sri-Karthikeya/driftcourt/pull/7");
    assert.equal(outcome.sonar.status, "PASSED");
    assert.deepEqual(outcome.files, ["k8s/web.yaml"]);
    assert.equal(outcome.attempts, 1);
    assert.equal(publishCalls, 1);
    assert.equal(prCalls, 1);
    assert.equal(gateCalls, 1);
    // Main checkout must remain completely untouched.
    assert.match(await readFile(join(repo, "k8s", "web.yaml"), "utf8"), /replicas: 2/);
    // Replay returns the exact persisted outcome without repeating work.
    const replay = await workflow.run(task);
    assert.deepEqual(replay, outcome);
    assert.equal(publishCalls, 1);
    assert.equal(prCalls, 1);
    assert.equal(gateCalls, 1);
  } finally {
    verdicts.close();
    ledger.close();
    await rm(root, { recursive: true, force: true });
  }
});
