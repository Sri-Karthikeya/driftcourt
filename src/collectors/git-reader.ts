import { execFile as execFileCallback } from "node:child_process";
import { lstat, readFile, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseAllDocuments } from "yaml";
import type { KubernetesResource, ResourceKind } from "./kube-port.js";
import { RESOURCE_KINDS } from "./kube-port.js";

const execFile = promisify(execFileCallback);
export interface GitSnapshot {
  readonly repository: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly recentCommits: readonly Readonly<{ sha: string; subject: string }>[];
  readonly resources: readonly KubernetesResource[];
  readonly sourceFilesByResource: Readonly<Record<string, readonly string[]>>;
  readonly warnings: readonly string[];
}
export interface GitReaderInput { readonly repository: string; readonly branch: string; readonly manifestPath: string }

export async function readGitSnapshot(input: GitReaderInput): Promise<GitSnapshot> {
  const requestedRoot = resolve(input.repository);
  const root = await realpath(requestedRoot);
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).trim();
  if (await realpath(top) !== root) throw new Error("configured path is not the Git repository root");
  const actualBranch = (await git(root, ["branch", "--show-current"])).trim();
  if (actualBranch !== input.branch) throw new Error(`checked-out branch ${actualBranch || "(detached)"} does not match configured read-only branch ${input.branch}`);
  const commitSha = (await git(root, ["rev-parse", "HEAD"])).trim();
  const log = (await git(root, ["log", "-n", "5", "--format=%H%x09%s"])).trim();
  const recentCommits = log ? log.split("\n").map((line) => {
    const [sha, ...subject] = line.split("\t");
    return { sha: sha ?? "", subject: subject.join("\t") };
  }) : [];
  const manifestRoot = resolve(root, input.manifestPath);
  assertContained(root, manifestRoot);
  const manifestReal = await realpath(manifestRoot);
  assertContained(root, manifestReal);
  const unsupported = new Set(["kustomization.yaml", "kustomization.yml", "Kustomization"]);
  const files = (await git(root, ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", input.manifestPath]))
    .split("\0").filter(Boolean).sort((a, b) => a.localeCompare(b));
  const resources: KubernetesResource[] = [];
  const sourceFilesByResource = new Map<string, string[]>();
  const warnings: string[] = [];
  for (const file of files) {
    const absolute = resolve(root, file);
    assertContained(root, absolute);
    const entry = await lstat(absolute);
    if (entry.isSymbolicLink()) throw new Error(`manifest symlinks are not followed: ${file}`);
    if (!entry.isFile()) continue;
    const fileReal = await realpath(absolute);
    if (!isWithin(manifestReal, fileReal)) throw new Error(`manifest escaped --manifest-path: ${file}`);
    if (unsupported.has(file.split(sep).at(-1) ?? "")) {
      warnings.push(`UNSUPPORTED_RENDERING: ${file} (plain YAML only)`);
      continue;
    }
    if (!new Set([".yaml", ".yml"]).has(extname(file).toLowerCase())) continue;
    const text = await readFile(fileReal, "utf8");
    const documents = parseAllDocuments(text, { uniqueKeys: true });
    for (const [index, document] of documents.entries()) {
      if (document.errors.length) throw new Error(`invalid YAML in ${file} document ${index + 1}: ${document.errors.map((error) => error.message).join("; ")}`);
      const parsed: unknown = document.toJSON();
      if (parsed === null || parsed === undefined) continue;
      if (!isResource(parsed)) {
        warnings.push(`UNSUPPORTED_DOCUMENT: ${file} document ${index + 1}`);
        continue;
      }
      if (!RESOURCE_KINDS.includes(parsed.kind as ResourceKind)) {
        warnings.push(`UNSUPPORTED_RESOURCE_KIND: ${parsed.kind} at ${file} document ${index + 1}`);
        continue;
      }
      if (parsed.kind === "Secret") continue;
      if (!parsed.metadata.namespace) throw new Error(`namespaced resource ${parsed.kind}/${parsed.metadata.name} must specify metadata.namespace`);
      resources.push(parsed);
      const key = `${parsed.apiVersion}|${parsed.kind}|${parsed.metadata.namespace ?? ""}|${parsed.metadata.name}`;
      sourceFilesByResource.set(key, [...(sourceFilesByResource.get(key) ?? []), file]);
    }
  }
  return { repository: root, branch: actualBranch, commitSha, recentCommits, resources, sourceFilesByResource: Object.fromEntries(sourceFilesByResource), warnings };
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFile("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
  return stdout;
}
function assertContained(root: string, path: string): void {
  const rel = relative(root, path);
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel)) throw new Error(`path escapes repository: ${path}`);
}
function isWithin(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}
function isResource(value: unknown): value is KubernetesResource {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  const metadata = candidate.metadata;
  return typeof candidate.apiVersion === "string" && typeof candidate.kind === "string" &&
    typeof metadata === "object" && metadata !== null && !Array.isArray(metadata) &&
    typeof (metadata as Record<string, unknown>).name === "string" &&
    ((metadata as Record<string, unknown>).namespace === undefined || typeof (metadata as Record<string, unknown>).namespace === "string");
}
