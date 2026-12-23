import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { z } from "zod";
import { StewardTaskSchema, type StewardTask } from "../agents/investigator.js";
import { createRedactor, ensurePrivateDir } from "../security.js";
import type { VerdictStore } from "../storage/verdict-store.js";
import { StewardLedger, type StewardLedgerState } from "../storage/steward-ledger.js";
import { validateTaskChanges, type TaskValidationResult } from "./task-validation.js";
import type { CodingTask, CodingTaskResult, TirionCheck, TirionTaskContext } from "./tirion-adapter.js";
import type { DraftPrRequest, DraftPrResult } from "./github-pr.js";
import type { SonarGateResult } from "./sonarqube.js";
import { GitWorktreeManager, type TaskWorktree } from "./git-worktree.js";
import { TirionAdapter, type TirionAdapterOptions } from "./tirion-adapter.js";
import { GitHubDraftPrClient } from "./github-pr.js";
import { GitHubChecksSonarReader } from "./github-checks.js";
import type { SonarQubeClient } from "./sonarqube.js";
import { KeshavaManifestValidator, type KeshavaRepositoryTestPort, type KeshavaSchemaPort } from "./keshava-validation.js";
import type { ObservationStore } from "../storage/observer-store.js";
import type { PolicyConfig } from "../engine/policy.js";
import type { KubeClientPort } from "../collectors/kube-port.js";

export interface KeshavaValidation {
  readonly schemaPassed: boolean;
  readonly policyPassed: boolean;
  readonly testsPassed: boolean;
  readonly liveComparisonPassed: boolean;
  readonly errors: readonly string[];
}
export type KeshavaStatus = "READY_FOR_REVIEW" | "DRAFT_PENDING" | "FAILED" | "BLOCKED" | "NEEDS_HUMAN";
export interface KeshavaOutcome {
  readonly taskId: string;
  readonly status: KeshavaStatus;
  readonly branch: string;
  readonly prUrl?: string;
  readonly files: readonly string[];
  readonly validation: KeshavaValidation;
  readonly sonar: Readonly<{ status: SonarGateResult["status"]; link?: string; reason?: string }>;
  readonly attempts: number;
  readonly reason?: string;
}
export interface KeshavaWorktreePort {
  create(taskId: string, baseRef: string): Promise<TaskWorktree>;
  readBaseFile(worktree: TaskWorktree, file: string): Promise<string>;
  changedFiles(worktree: TaskWorktree): Promise<readonly string[]>;
  diff(worktree: TaskWorktree): Promise<string>;
}
export interface KeshavaCodingAgentPort {
  check(context: TirionTaskContext): Promise<TirionCheck>;
  run(task: CodingTask): Promise<CodingTaskResult>;
}
export interface KeshavaSemanticValidator {
  /** Must run schema, policy re-check, configured repository tests, and a fresh read-only live comparison. */
  validate(task: StewardTask, worktree: TaskWorktree, changedFiles: readonly string[], diff: string): Promise<KeshavaValidation>;
}
export interface KeshavaPublisher {
  commitAndPush(worktree: TaskWorktree, allowedFiles: readonly string[], taskId: string, authorizePublish: boolean): Promise<Readonly<{ status: "pushed" | "blocked" | "unknown"; headSha?: string; reason?: string }>>;
}
export interface KeshavaDraftPrPort {
  createOrFindDraft(request: DraftPrRequest, cwd?: string): Promise<DraftPrResult>;
}
export interface KeshavaSonarGatePort {
  readPullRequestGate(owner: string, repository: string, headSha: string, pullRequest: string): Promise<SonarGateResult>;
}
export interface KeshavaCompositionOptions {
  readonly repositoryPath: string;
  readonly privateRoot: string;
  readonly worktreeRoot: string;
  readonly ledgerPath: string;
  readonly baseRef: string;
  readonly owner: string;
  readonly repository: string;
  readonly projectKey: string;
  readonly prTitle: string;
  readonly rollbackNote: string;
  readonly agentDisplayName: string;
  readonly verdicts: VerdictStore;
  readonly findings: Pick<ObservationStore, "findings">;
  readonly policy: PolicyConfig;
  readonly kube: Pick<KubeClientPort, "listResources">;
  readonly tirion?: Pick<TirionAdapterOptions, "binary" | "accessProfile" | "requireShellRecord" | "environment">;
  readonly repositoryTests?: KeshavaRepositoryTestPort;
  readonly schemaValidator?: KeshavaSchemaPort;
  readonly sonarClient?: SonarQubeClient;
  readonly authorizePublish?: boolean;
  readonly authorizeDraftPr?: boolean;
}

export interface KeshavaOptions {
  readonly verdicts: VerdictStore;
  readonly ledger: StewardLedger;
  readonly worktrees: KeshavaWorktreePort;
  readonly agent: KeshavaCodingAgentPort;
  readonly semanticValidator: KeshavaSemanticValidator;
  readonly publisher: KeshavaPublisher;
  readonly draftPr: KeshavaDraftPrPort;
  readonly sonarGate: KeshavaSonarGatePort;
  readonly privateRoot: string;
  readonly worktreeRoot: string;
  readonly baseRef: string;
  readonly owner: string;
  readonly repository: string;
  readonly projectKey: string;
  readonly prTitle: string;
  readonly rollbackNote: string;
  readonly agentDisplayName: string;
  readonly authorizePublish?: boolean;
  readonly authorizeDraftPr?: boolean;
  readonly maxRepairAttempts?: number;
  readonly gateTimeoutMs?: number;
  readonly gatePollMs?: number;
  readonly now?: () => Date;
  readonly sleep?: (milliseconds: number) => Promise<void>;
  readonly evidenceSummary?: (task: StewardTask) => string;
}

const KeshavaOutcomeSchema = z.object({
  taskId: z.string(), status: z.enum(["READY_FOR_REVIEW", "DRAFT_PENDING", "FAILED", "BLOCKED", "NEEDS_HUMAN"]),
  branch: z.string(), prUrl: z.string().optional(), files: z.array(z.string()),
  validation: z.object({ schemaPassed: z.boolean(), policyPassed: z.boolean(), testsPassed: z.boolean(), liveComparisonPassed: z.boolean(), errors: z.array(z.string()) }),
  sonar: z.object({ status: z.enum(["PASSED", "FAILED", "NOT_COMPUTED"]), link: z.string().optional(), reason: z.string().optional() }),
  attempts: z.number().int().nonnegative(), reason: z.string().optional(),
});
const EMPTY_VALIDATION: KeshavaValidation = { schemaPassed: false, policyPassed: false, testsPassed: false, liveComparisonPassed: false, errors: [] };
const NOT_COMPUTED: KeshavaOutcome["sonar"] = { status: "NOT_COMPUTED", reason: "SonarQube PR gate has not been computed" };
/** KESHAVA orchestration. Live Git and GitHub writes require two separate explicit flags. */
export class KeshavaWorkflow {
  readonly #options: KeshavaOptions;
  readonly #inFlight = new Map<string, Promise<KeshavaOutcome>>();
  readonly #now: () => Date;
  readonly #sleep: (milliseconds: number) => Promise<void>;
  readonly #redact: (value: unknown) => string;

  constructor(options: KeshavaOptions) {
    if (!isAbsolute(options.privateRoot) || !isAbsolute(options.worktreeRoot)) throw new Error("KESHAVA privateRoot and worktreeRoot must be absolute");
    if (!options.baseRef || options.baseRef.startsWith("-") || /[\0\r\n]/.test(options.baseRef)) throw new Error("KESHAVA baseRef is invalid");
    if (!Number.isSafeInteger(options.maxRepairAttempts ?? 2) || (options.maxRepairAttempts ?? 2) < 0 || (options.maxRepairAttempts ?? 2) > 2) throw new Error("KESHAVA repair attempts must be between zero and two");
    this.#options = options;
    this.#now = options.now ?? (() => new Date());
    this.#sleep = options.sleep ?? ((milliseconds) => new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds)));
    this.#redact = createRedactor();
  }

  close(): void { this.#options.ledger.close(); }

  run(value: unknown): Promise<KeshavaOutcome> {
    const parsed = StewardTaskSchema.safeParse(value);
    if (!parsed.success) return Promise.resolve(this.#outcome("", "FAILED", "", [], EMPTY_VALIDATION, NOT_COMPUTED, 0, "StewardTask did not match driftcourt/steward-task/v1"));
    const task = parsed.data as StewardTask;
    const active = this.#inFlight.get(task.taskId);
    if (active) return active;
    const operation = this.#run(task).finally(() => this.#inFlight.delete(task.taskId));
    this.#inFlight.set(task.taskId, operation);
    return operation;
  }

  async #run(task: StewardTask): Promise<KeshavaOutcome> {
    if (!/^[a-f0-9][a-f0-9._-]{0,63}$/i.test(task.taskId) || task.idempotencyKey !== task.taskId || task.allowedFiles.some((path) => !safeRelativePath(path))) {
      return this.#outcome(task.taskId, "BLOCKED", "", [], EMPTY_VALIDATION, NOT_COMPUTED, 0, "task identity or file allowlist is unsafe");
    }
    const versionMatch = /^(.+):v([1-9][0-9]*)$/.exec(task.verdictRef);
    const findingId = versionMatch?.[1];
    const version = Number(versionMatch?.[2]);
    const verdict = findingId ? this.#options.verdicts.get(findingId, version) : undefined;
    if (!verdict || verdict.verdict !== "ADOPT_CANDIDATE" || verdict.findingId !== task.findingId ||
        verdict.stewardTask === undefined || hash(verdict.stewardTask) !== hash(task) || task.evidenceRefs.some((reference) => !verdict.evidenceUsed.includes(reference))) {
      return this.#outcome(task.taskId, "BLOCKED", "", [], EMPTY_VALIDATION, NOT_COMPUTED, 0, "task is not the exact persisted ADOPT_CANDIDATE handoff or its evidence is missing");
    }
    const prior = this.#options.ledger.get(task.taskId);
    if (prior) {
      if (prior.idempotencyKey !== task.idempotencyKey || prior.requestHash !== hash(task)) {
        return this.#outcome(task.taskId, "FAILED", "", [], EMPTY_VALIDATION, NOT_COMPUTED, prior.attempts, "task idempotency key conflicts with persisted intent");
      }
      const saved = KeshavaOutcomeSchema.safeParse(prior.outcome);
      if (prior.state === "DONE" && saved.success) return saved.data as KeshavaOutcome;
      return this.#outcome(task.taskId, "NEEDS_HUMAN", "", [], EMPTY_VALIDATION, NOT_COMPUTED, prior.attempts, `interrupted KESHAVA task is ${prior.state}; inspect its private worktree and remote state before retrying`);
    }
    const sessionId = `driftcourt-${task.taskId.slice(0, 48)}`;
    const evidenceSummary = this.#redact((this.#options.evidenceSummary?.(task) ?? "Evidence references are recorded in the persisted verdict.").slice(0, 2_000));
    const prompt = this.#redact(buildPrompt(task, evidenceSummary));
    const intent = this.#options.ledger.begin({
      taskId: task.taskId, idempotencyKey: task.idempotencyKey, requestHash: hash(task), sessionId,
      promptHash: hash(prompt), worktreePath: join(resolve(this.#options.worktreeRoot), task.taskId.toLowerCase()), updatedAt: this.#now().toISOString(),
    });
    if (intent.status !== "created") {
      return this.#outcome(task.taskId, "NEEDS_HUMAN", "", [], EMPTY_VALIDATION, NOT_COMPUTED, intent.status === "existing" ? intent.record.attempts : 0, "KESHAVA intent already exists or conflicts; inspect before retrying");
    }
    let worktree: TaskWorktree;
    try { worktree = await this.#options.worktrees.create(task.taskId, this.#options.baseRef); }
    catch {
      const outcome = this.#outcome(task.taskId, "BLOCKED", "", [], EMPTY_VALIDATION, NOT_COMPUTED, 0, "isolated task worktree could not be prepared");
      this.#finish(task.taskId, "UNKNOWN", outcome);
      return outcome;
    }
    const check = await this.#options.agent.check({ taskId: task.taskId, sessionId: `${sessionId}-a1`, workspace: worktree.path }).catch(() => undefined);
    if (!check?.safeToRun) {
      const outcome = this.#outcome(task.taskId, "BLOCKED", worktree.branch, [], EMPTY_VALIDATION, NOT_COMPUTED, 0, check?.warnings.join("; ") ?? "Tirion safety check could not be completed");
      this.#finish(task.taskId, "UNKNOWN", outcome);
      return outcome;
    }
    const promptFile = join(resolve(this.#options.privateRoot), `${task.taskId}.a1.md`);
    try {
      await ensurePrivateDir(this.#options.privateRoot);
      await writeFile(promptFile, prompt, { mode: 0o600, flag: "wx" });
    } catch {
      const outcome = this.#outcome(task.taskId, "NEEDS_HUMAN", worktree.branch, [], EMPTY_VALIDATION, NOT_COMPUTED, 0, "private task prompt could not be safely created; inspect before retrying");
      this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
      return outcome;
    }

    const maxAttempts = (this.#options.maxRepairAttempts ?? 2) + 1;
    let lastFiles: readonly string[] = [];
    let lastValidation: KeshavaValidation = EMPTY_VALIDATION;
    let feedback = "";
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const attemptPrompt = attempt === 1 ? prompt : this.#redact(buildPrompt(task, evidenceSummary, feedback));
      const attemptPromptFile = join(resolve(this.#options.privateRoot), `${task.taskId}.a${attempt}.md`);
      if (attempt > 1) {
        try { await writeFile(attemptPromptFile, attemptPrompt, { mode: 0o600, flag: "wx" }); }
        catch {
          const outcome = this.#outcome(task.taskId, "NEEDS_HUMAN", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt - 1, "repair prompt already exists or could not be written safely");
          this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
          return outcome;
        }
      }
      this.#options.ledger.update(task.taskId, "CODING", this.#now().toISOString(), undefined, true, hash(attemptPrompt));
      const result = await this.#options.agent.run({
        taskId: task.taskId, artifactId: `${task.taskId}-a${attempt}`, sessionId: `${sessionId}-a${attempt}`,
        workspace: worktree.path, promptFile: attemptPromptFile, allowedPaths: task.allowedFiles, timeoutMs: 10 * 60_000,
      }).catch(() => undefined);
      if (!result || result.status !== "succeeded") {
        feedback = result?.exitClassification ?? `coding task status was ${result?.status ?? "unavailable"}`;
        if (attempt < maxAttempts) continue;
        const outcome = this.#outcome(task.taskId, "BLOCKED", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, this.#redact(feedback));
        this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
        return outcome;
      }
      lastFiles = result.changedFiles;
      this.#options.ledger.update(task.taskId, "VALIDATING", this.#now().toISOString());
      const scope = await validateTaskChanges(worktree.path, task.allowedFiles, result.changedFiles);
      let semantic: KeshavaValidation = { schemaPassed: false, policyPassed: false, testsPassed: false, liveComparisonPassed: false, errors: ["semantic validation did not run"] };
      if (scope.ok) {
        try { semantic = await this.#options.semanticValidator.validate(task, worktree, result.changedFiles, await this.#options.worktrees.diff(worktree)); }
        catch { semantic = { schemaPassed: false, policyPassed: false, testsPassed: false, liveComparisonPassed: false, errors: ["semantic validation failed unexpectedly"] }; }
      }
      lastValidation = combineValidation(scope, semantic);
      if (!allValid(lastValidation)) {
        feedback = lastValidation.errors.join("; ") || "one or more required KESHAVA validation gates did not pass";
        if (attempt < maxAttempts) continue;
        const outcome = this.#outcome(task.taskId, "NEEDS_HUMAN", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, this.#redact(feedback));
        this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
        return outcome;
      }
      if (this.#options.authorizePublish !== true) {
        const outcome = this.#outcome(task.taskId, "BLOCKED", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, "commit and push require separate explicit live-integration authorization");
        this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
        return outcome;
      }
      this.#options.ledger.update(task.taskId, "PUBLISHING", this.#now().toISOString());
      const published = await this.#options.publisher.commitAndPush(worktree, task.allowedFiles, task.taskId, true).catch(() => ({ status: "unknown" as const, reason: "Git publish outcome is uncertain" }));
      if (published.status !== "pushed" || !published.headSha) {
        const outcome = this.#outcome(task.taskId, published.status === "blocked" ? "BLOCKED" : "NEEDS_HUMAN", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, published.reason ?? "task branch commit/push did not complete with a verified commit SHA");
        this.#finish(task.taskId, "UNKNOWN", outcome);
        return outcome;
      }
      if (this.#options.authorizeDraftPr !== true) {
        const outcome = this.#outcome(task.taskId, "DRAFT_PENDING", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, "task branch was published; draft PR creation awaits separate authorization");
        this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
        return outcome;
      }
      this.#options.ledger.update(task.taskId, "PR_PENDING", this.#now().toISOString());
      const prRequest: DraftPrRequest = {
        owner: this.#options.owner, repository: this.#options.repository, headBranch: worktree.branch, baseBranch: this.#options.baseRef,
        title: this.#options.prTitle, body: buildPrBody(task, lastValidation, this.#options.rollbackNote, this.#options.agentDisplayName), authorizeCreate: true,
      };
      const pr: DraftPrResult = await this.#options.draftPr.createOrFindDraft(prRequest, worktree.path).catch((): DraftPrResult => ({ status: "unknown", branch: worktree.branch, base: this.#options.baseRef, reason: "GitHub PR state is uncertain" }));
      if ((pr.status !== "created_draft" && pr.status !== "existing_draft") || !pr.url) {
        const outcome = this.#outcome(task.taskId, pr.status === "blocked" ? "BLOCKED" : "NEEDS_HUMAN", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, pr.reason ?? "matching draft PR could not be confirmed", pr.url);
        this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
        return outcome;
      }
      const pullRequest = /\/pull\/(\d+)\/?$/.exec(pr.url)?.[1];
      if (!pullRequest) {
        const outcome = this.#outcome(task.taskId, "NEEDS_HUMAN", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, attempt, "draft PR URL does not contain a valid pull request number", pr.url);
        this.#finish(task.taskId, "UNKNOWN", outcome);
        return outcome;
      }
      const gate = await this.#waitForGate(published.headSha, pullRequest);
      if (gate.status === "PASSED") {
        const outcome = this.#outcome(task.taskId, "READY_FOR_REVIEW", worktree.branch, lastFiles, lastValidation, gate, attempt, undefined, pr.url);
        this.#finish(task.taskId, "DONE", outcome);
        return outcome;
      }
      if (gate.status === "FAILED" && attempt < maxAttempts) {
        feedback = gate.reason ?? "SonarQube PR quality gate failed";
        continue;
      }
      const outcome = this.#outcome(task.taskId, gate.status === "FAILED" ? "NEEDS_HUMAN" : "DRAFT_PENDING", worktree.branch, lastFiles, lastValidation, gate, attempt, gate.reason, pr.url);
      this.#finish(task.taskId, gate.status === "FAILED" ? "NEEDS_HUMAN" : "PR_PENDING", outcome);
      return outcome;
    }
    const outcome = this.#outcome(task.taskId, "NEEDS_HUMAN", worktree.branch, lastFiles, lastValidation, NOT_COMPUTED, maxAttempts, feedback || "repair attempts exhausted");
    this.#finish(task.taskId, "NEEDS_HUMAN", outcome);
    return outcome;
  }

  async #waitForGate(headSha: string, pullRequest: string): Promise<SonarGateResult> {
    const timeout = this.#options.gateTimeoutMs ?? 90_000;
    const poll = this.#options.gatePollMs ?? 2_000;
    if (!Number.isSafeInteger(timeout) || timeout < 1 || !Number.isSafeInteger(poll) || poll < 1) return { status: "NOT_COMPUTED", projectKey: this.#options.projectKey, pullRequest, checkedAt: this.#now().toISOString(), reason: "Sonar gate wait configuration is invalid" };
    const deadline = Date.now() + timeout;
    let result: SonarGateResult;
    do {
      result = await this.#options.sonarGate.readPullRequestGate(this.#options.owner, this.#options.repository, headSha, pullRequest).catch(() => ({ status: "NOT_COMPUTED" as const, projectKey: this.#options.projectKey, pullRequest, checkedAt: this.#now().toISOString(), reason: "GitHub Checks could not be read" }));
      if (result.status !== "NOT_COMPUTED") return result;
      if (Date.now() >= deadline) return { ...result, reason: result.reason ?? "bounded Sonar gate wait expired" };
      await this.#sleep(Math.min(poll, Math.max(0, deadline - Date.now())));
    } while (Date.now() <= deadline);
    return { status: "NOT_COMPUTED", projectKey: this.#options.projectKey, pullRequest, checkedAt: this.#now().toISOString(), reason: "bounded Sonar gate wait expired" };
  }

  #outcome(taskId: string, status: KeshavaStatus, branch: string, files: readonly string[], validation: KeshavaValidation, sonar: KeshavaOutcome["sonar"], attempts: number, reason?: string, prUrl?: string): KeshavaOutcome {
    return { taskId, status, branch, ...(prUrl ? { prUrl } : {}), files: [...files], validation,
      sonar: { status: sonar.status, ...(sonar.link ? { link: sonar.link } : {}), ...(sonar.reason ? { reason: this.#redact(sonar.reason) } : {}) },
      attempts, ...(reason ? { reason: this.#redact(reason) } : {}) };
  }

  #finish(taskId: string, state: StewardLedgerState, outcome: KeshavaOutcome): void {
    this.#options.ledger.update(taskId, state, this.#now().toISOString(), outcome);
  }
}

export class GitHubChecksFirstSonarReader implements KeshavaSonarGatePort {
  readonly #checks: KeshavaSonarGatePort;
  readonly #direct: SonarQubeClient | undefined;
  readonly #projectKey: string;
  constructor(checks: KeshavaSonarGatePort = new GitHubChecksSonarReader(), direct?: SonarQubeClient, projectKey = "") {
    this.#checks = checks;
    this.#direct = direct;
    this.#projectKey = projectKey;
  }
  async readPullRequestGate(owner: string, repository: string, headSha: string, pullRequest: string): Promise<SonarGateResult> {
    const github = await this.#checks.readPullRequestGate(owner, repository, headSha, pullRequest);
    if (github.status !== "NOT_COMPUTED" || !this.#direct) return github;
    return this.#direct.readPullRequestGate(this.#projectKey, pullRequest);
  }
}

export function createKeshavaWorkflow(composition: KeshavaCompositionOptions): KeshavaWorkflow {
  const worktrees = new GitWorktreeManager(composition.repositoryPath, composition.worktreeRoot);
  const ledger = new StewardLedger(composition.ledgerPath);
  const agent = new TirionAdapter({
    privateRoot: composition.privateRoot, worktreeRoot: composition.worktreeRoot, mainCheckout: composition.repositoryPath,
    ...(composition.tirion?.binary ? { binary: composition.tirion.binary } : {}),
    ...(composition.tirion?.accessProfile ? { accessProfile: composition.tirion.accessProfile } : {}),
    ...(composition.tirion?.requireShellRecord !== undefined ? { requireShellRecord: composition.tirion.requireShellRecord } : {}),
    ...(composition.tirion?.environment ? { environment: composition.tirion.environment } : {}),
  });
  const semanticValidator = new KeshavaManifestValidator({
    findings: composition.findings, policy: composition.policy, kube: composition.kube,
    baseFiles: worktrees, ...(composition.repositoryTests ? { tests: composition.repositoryTests } : {}),
    ...(composition.schemaValidator ? { schema: composition.schemaValidator } : {}),
  });
  return new KeshavaWorkflow({
    verdicts: composition.verdicts, ledger, worktrees, agent, semanticValidator, publisher: worktrees,
    draftPr: new GitHubDraftPrClient(), sonarGate: new GitHubChecksFirstSonarReader(new GitHubChecksSonarReader(), composition.sonarClient, composition.projectKey),
    privateRoot: composition.privateRoot, worktreeRoot: composition.worktreeRoot, baseRef: composition.baseRef,
    owner: composition.owner, repository: composition.repository, projectKey: composition.projectKey,
    prTitle: composition.prTitle, rollbackNote: composition.rollbackNote, agentDisplayName: composition.agentDisplayName,
    authorizePublish: composition.authorizePublish ?? false, authorizeDraftPr: composition.authorizeDraftPr ?? false,
    // SonarQube Cloud often needs more than the 90 s default to post its check.
    gateTimeoutMs: 15 * 60_000, gatePollMs: 10_000,
  });
}

function combineValidation(scope: TaskValidationResult, semantic: KeshavaValidation): KeshavaValidation {
  return {
    schemaPassed: scope.ok && semantic.schemaPassed,
    policyPassed: scope.ok && semantic.policyPassed,
    testsPassed: scope.ok && semantic.testsPassed,
    liveComparisonPassed: scope.ok && semantic.liveComparisonPassed,
    errors: [...scope.errors, ...semantic.errors],
  };
}
function allValid(result: KeshavaValidation): boolean {
  return result.schemaPassed && result.policyPassed && result.testsPassed && result.liveComparisonPassed && result.errors.length === 0;
}
function safeRelativePath(path: string): boolean {
  return path.length > 0 && !isAbsolute(path) && !/^[A-Za-z]:/.test(path) && !path.includes("\\") && !/[\x00-\x1f\x7f]/.test(path) && path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}
function hash(value: unknown): string { return createHash("sha256").update(JSON.stringify(value)).digest("hex"); }
function buildPrompt(task: StewardTask, evidenceSummary: string, repairFindings = ""): string {
  return [
    `# KESHAVA task ${task.taskId}`,
    "Preserve the approved live Kubernetes change in Git. Never access or mutate a cluster.",
    `Resource: ${task.resource.kind}/${task.resource.namespace}/${task.resource.name}`,
    `Field path: ${task.fieldPath}`,
    `Previous desired value: ${JSON.stringify(task.previousValue)}`,
    `Target value from live state: ${JSON.stringify(task.targetValue)}`,
    `Allowed files only: ${task.allowedFiles.join(", ")}`,
    `Redacted evidence summary: ${evidenceSummary}`,
    ...(repairFindings ? [`Actual validation findings to repair: ${repairFindings}`] : []),
    "Change only the exact target field in the listed manifest. Preserve unrelated content. Do not change other files, run cluster commands, access secrets, or make network calls.",
  ].join("\n");
}
function buildPrBody(task: StewardTask, validation: KeshavaValidation, rollbackNote: string, agentDisplayName: string): string {
  return [
    `Approved finding: ${task.findingId}`,
    `Verdict reference: ${task.verdictRef}`,
    `Evidence references: ${task.evidenceRefs.join(", ")}`,
    `Validation: schema=${validation.schemaPassed}, policy=${validation.policyPassed}, tests=${validation.testsPassed}, live-comparison=${validation.liveComparisonPassed}`,
    "No cluster changes were made.",
    `Rollback note: ${rollbackNote}`,
    `Coding agent: ${agentDisplayName}`,
  ].join("\n");
}
