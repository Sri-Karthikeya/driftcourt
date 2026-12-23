import { execFile as execFileCallback } from "node:child_process";
import { isDeepStrictEqual, promisify } from "node:util";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseAllDocuments } from "yaml";
import type { StewardTask } from "../agents/investigator.js";
import { type KubeClientPort, type KubernetesResource, RESOURCE_KINDS, type ResourceKind } from "../collectors/kube-port.js";
import { canonicalQuantity, diffResources, hashValue } from "../engine/normalize.js";
import { evaluatePolicy, type PolicyConfig } from "../engine/policy.js";
import type { StoredFinding } from "../storage/observer-store.js";
import type { KeshavaSemanticValidator, KeshavaValidation, KeshavaWorktreePort } from "./keshava.js";
import type { TaskWorktree } from "./git-worktree.js";

const execFile = promisify(execFileCallback);
export interface KeshavaFindingSource { findings(): readonly StoredFinding[] }
export interface KeshavaRepositoryTestPort { run(worktreePath: string): Promise<Readonly<{ passed: boolean; errors: readonly string[] }>> }
export interface KeshavaSchemaPort { validate(resource: KubernetesResource, file: string): Promise<Readonly<{ passed: boolean; errors: readonly string[] }>> }
export interface ExecFileTestOptions {
  readonly binary: string;
  readonly args: readonly string[];
  readonly timeoutMs?: number;
  readonly environment?: Readonly<Record<string, string | undefined>>;
}

/** Runs an explicitly configured repository-test command without a shell. */
export class ExecFileKeshavaTests implements KeshavaRepositoryTestPort {
  readonly #options: ExecFileTestOptions;
  constructor(options: ExecFileTestOptions) {
    if (!options.binary || options.binary.startsWith("-")) throw new Error("repository test executable is invalid");
    if (!Number.isSafeInteger(options.timeoutMs ?? 15 * 60_000) || (options.timeoutMs ?? 15 * 60_000) < 1) throw new Error("repository test timeout is invalid");
    this.#options = options;
  }
  async run(worktreePath: string): Promise<Readonly<{ passed: boolean; errors: readonly string[] }>> {
    const environment: NodeJS.ProcessEnv = {};
    const allowed = this.#options.environment ?? { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG, LC_ALL: process.env.LC_ALL, TMPDIR: process.env.TMPDIR };
    for (const [key, value] of Object.entries(allowed)) if (value !== undefined && /^[A-Z_][A-Z0-9_]*$/.test(key)) environment[key] = value;
    try {
      await execFile(this.#options.binary, [...this.#options.args], { cwd: worktreePath, encoding: "utf8", env: environment, timeout: this.#options.timeoutMs ?? 15 * 60_000, maxBuffer: 8 * 1024 * 1024 });
      return { passed: true, errors: [] };
    } catch {
      return { passed: false, errors: ["configured repository tests failed or could not be started"] };
    }
  }
}

/** Concrete KESHAVA safety checks: exact field-only edit, policy, tests, and fresh read-only live comparison. */
export class KeshavaManifestValidator implements KeshavaSemanticValidator {
  readonly #findings: KeshavaFindingSource;
  readonly #policy: PolicyConfig;
  readonly #kube: Pick<KubeClientPort, "listResources">;
  readonly #tests: KeshavaRepositoryTestPort | undefined;
  readonly #schema: KeshavaSchemaPort | undefined;
  readonly #baseFiles: Pick<KeshavaWorktreePort, "readBaseFile">;
  constructor(options: Readonly<{ findings: KeshavaFindingSource; policy: PolicyConfig; kube: Pick<KubeClientPort, "listResources">; baseFiles: Pick<KeshavaWorktreePort, "readBaseFile">; tests?: KeshavaRepositoryTestPort; schema?: KeshavaSchemaPort }>) {
    this.#findings = options.findings;
    this.#policy = options.policy;
    this.#kube = options.kube;
    this.#tests = options.tests;
    this.#schema = options.schema;
    this.#baseFiles = options.baseFiles;
  }

  async validate(task: StewardTask, worktree: TaskWorktree, changedFiles: readonly string[], _diff: string): Promise<KeshavaValidation> {
    const errors: string[] = [];
    if (task.allowedFiles.length !== 1 || changedFiles.length !== 1 || task.allowedFiles[0] !== changedFiles[0]) {
      return invalid("only the exact one-file manifest task is supported");
    }
    const file = task.allowedFiles[0];
    if (!file || !safeRelativePath(file) || !RESOURCE_KINDS.includes(task.resource.kind as ResourceKind)) return invalid("task resource or manifest path is unsupported");
    const version = /^.+:v([1-9][0-9]*)$/.exec(task.verdictRef)?.[1];
    const finding = this.#findings.findings().find((candidate) => candidate.findingId === task.findingId && candidate.version === Number(version));
    if (!finding) return invalid("persisted source finding is unavailable");
    let baselineText: string;
    let changedText: string;
    try {
      baselineText = await this.#baseFiles.readBaseFile(worktree, file);
      changedText = await readFile(join(worktree.path, file), "utf8");
    } catch {
      return invalid("baseline or changed manifest could not be read safely");
    }
    const baseline = parseDocuments(baselineText);
    const changed = parseDocuments(changedText);
    if (!baseline.ok) return invalid(...baseline.errors);
    if (!changed.ok) return invalid(...changed.errors);
    if (baseline.values.length !== changed.values.length) return invalid("manifest document count changed");
    const targetIndexes: number[] = [];
    const baselineResources = baseline.values.map((value, index) => resourceAt(value, task, index, targetIndexes));
    if (targetIndexes.length !== 1) return invalid("baseline manifest does not contain exactly one target resource");
    const targetIndex = targetIndexes[0]!;
    const changedTargetIndexes: number[] = [];
    const changedResources = changed.values.map((value, index) => resourceAt(value, task, index, changedTargetIndexes));
    if (changedTargetIndexes.length !== 1 || changedTargetIndexes[0] !== targetIndex) return invalid("changed manifest does not contain the exact target resource");
    const before = baselineResources[targetIndex];
    const after = changedResources[targetIndex];
    if (!before || !after) return invalid("target resource is missing from the manifest");
    const beforeValue = atPath(before, task.fieldPath);
    const afterValue = atPath(after, task.fieldPath);
    if (!sameSentinel(beforeValue, task.previousValue, task.fieldPath)) errors.push("baseline field no longer matches the approved previous value");
    if (!sameSentinel(afterValue, task.targetValue, task.fieldPath)) errors.push("changed field does not match the approved target value");
    const changedPaths = changedLeafPaths(before, after);
    if (changedPaths.length !== 1 || changedPaths[0] !== task.fieldPath) errors.push(`manifest changes exceed the one approved field: ${changedPaths.join(", ") || "no semantic change"}`);
    for (let index = 0; index < baseline.values.length; index += 1) {
      if (index !== targetIndex && !isDeepStrictEqual(baseline.values[index], changed.values[index])) errors.push(`unrelated YAML document ${index + 1} changed`);
    }
    const builtInSchema = hasKubernetesShape(after, task);
    const schema = this.#schema ? await this.#schema.validate(after, file).catch(() => ({ passed: false, errors: ["schema validation could not be completed"] })) : { passed: builtInSchema, errors: builtInSchema ? [] : ["manifest failed built-in Kubernetes structural checks"] };
    errors.push(...schema.errors);
    const tests = await this.#repositoryTests(worktree.path);
    errors.push(...tests.errors);
    let liveResource: KubernetesResource | undefined;
    let liveComparisonPassed = false;
    try {
      const live = await this.#kube.listResources(task.resource.kind as ResourceKind, task.resource.namespace);
      const matches = live.items.filter((resource) => resource.kind === task.resource.kind && resource.metadata.name === task.resource.name && (resource.metadata.namespace ?? "") === task.resource.namespace);
      if (matches.length === 1) {
        liveResource = matches[0];
        liveComparisonPassed = !diffResources([after], matches).some((delta) => delta.kind === task.resource.kind && delta.namespace === task.resource.namespace && delta.name === task.resource.name && delta.fieldPath === task.fieldPath);
      }
    } catch {
      liveComparisonPassed = false;
    }
    if (!liveComparisonPassed) errors.push("fresh read-only live comparison did not prove the adopted field matches");
    const originalPolicy = evaluatePolicy(finding, this.#policy);
    const freshPolicy = liveResource ? evaluatePolicy({ ...finding, desiredRedacted: afterValue, liveRedacted: atPath(liveResource, task.fieldPath) }, this.#policy) : [];
    const policyViolations = [...originalPolicy, ...freshPolicy].filter((result) => result.status === "VIOLATION");
    const policyPassed = policyViolations.length === 0;
    if (!policyPassed) errors.push(...policyViolations.map((result) => `policy ${result.ruleId}: ${result.explanation}`));
    return { schemaPassed: schema.passed, policyPassed, testsPassed: tests.passed, liveComparisonPassed, errors };
  }

  async #repositoryTests(worktreePath: string): Promise<Readonly<{ passed: boolean; errors: readonly string[] }>> {
    let configured = false;
    try {
      const manifest: unknown = JSON.parse(await readFile(join(worktreePath, "package.json"), "utf8"));
      const scripts = record(record(manifest)?.scripts);
      configured = typeof scripts?.test === "string" && scripts.test.trim().length > 0;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return { passed: true, errors: [] };
      return { passed: false, errors: ["package.json could not be inspected for configured tests"] };
    }
    if (!configured) return { passed: true, errors: [] };
    if (!this.#tests) return { passed: false, errors: ["repository tests are configured but no restricted test runner is available"] };
    return this.#tests.run(worktreePath);
  }
}

function parseDocuments(text: string): Readonly<{ ok: true; values: unknown[] }> | Readonly<{ ok: false; errors: string[] }> {
  try {
    const documents = parseAllDocuments(text, { uniqueKeys: true });
    const errors = documents.flatMap((document, index) => document.errors.map((error) => `YAML document ${index + 1}: ${error.message}`));
    return errors.length ? { ok: false, errors } : { ok: true, values: documents.map((document) => document.toJS()) };
  } catch {
    return { ok: false, errors: ["YAML parse failed"] };
  }
}
function resourceAt(value: unknown, task: StewardTask, index: number, matches: number[]): KubernetesResource | undefined {
  if (!record(value)) return undefined;
  const resource = value as KubernetesResource;
  if (resource.kind === task.resource.kind && resource.metadata?.name === task.resource.name && (resource.metadata.namespace ?? "") === task.resource.namespace) {
    matches.push(index);
    return resource;
  }
  return resource;
}
function hasKubernetesShape(resource: KubernetesResource, task: StewardTask): boolean {
  const metadata = record(resource.metadata);
  const needsSpec = ["Deployment", "StatefulSet", "Service", "Ingress", "HorizontalPodAutoscaler"].includes(resource.kind);
  if (typeof resource.apiVersion !== "string" || resource.apiVersion.length === 0 || resource.kind !== task.resource.kind ||
      typeof metadata?.name !== "string" || metadata.name !== task.resource.name || (metadata.namespace ?? "") !== task.resource.namespace) return false;
  if (needsSpec && !record(resource.spec)) return false;
  if (resource.kind === "ConfigMap" && resource.data !== undefined && !record(resource.data)) return false;
  return true;
}
function atPath(root: unknown, path: string): unknown {
  const tokens = path.match(/(?:^|\.)([^.[\]]+)|\[(\d+)\]/g);
  if (!tokens || tokens.join("") !== path) return undefined;
  let current = root;
  for (const token of tokens) {
    if (token.startsWith("[")) current = Array.isArray(current) ? current[Number(token.slice(1, -1))] : undefined;
    else current = record(current)?.[token.replace(/^\./, "")];
  }
  return current;
}
function changedLeafPaths(before: unknown, after: unknown, path = ""): string[] {
  if (isDeepStrictEqual(before, after)) return [];
  if (Array.isArray(before) && Array.isArray(after)) {
    const output: string[] = [];
    for (let index = 0; index < Math.max(before.length, after.length); index += 1) output.push(...changedLeafPaths(before[index], after[index], `${path}[${index}]`));
    return output;
  }
  const left = record(before);
  const right = record(after);
  if (left && right) {
    const output: string[] = [];
    for (const key of [...new Set([...Object.keys(left), ...Object.keys(right)])].sort((a, b) => Number(a > b) - Number(a < b))) output.push(...changedLeafPaths(left[key], right[key], path ? `${path}.${key}` : key));
    return output;
  }
  return [path];
}
function sameSentinel(actual: unknown, expected: unknown, path: string): boolean {
  if (expected === "[MISSING]") return actual === undefined;
  // "100m" and "0.1" are the same quantity.
  return isDeepStrictEqual(actual, expected) || hashValue(canonicalQuantity(actual, path)) === hashValue(canonicalQuantity(expected, path));
}
function safeRelativePath(path: string): boolean {
  return path.length > 0 && !path.includes("\\") && !/[\0-\x1f\x7f]/.test(path) && path.split("/").every((segment) => segment.length > 0 && segment !== "." && segment !== "..");
}
function invalid(...errors: string[]): KeshavaValidation { return { schemaPassed: false, policyPassed: false, testsPassed: false, liveComparisonPassed: false, errors }; }
function record(value: unknown): Record<string, unknown> | undefined { return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined; }
