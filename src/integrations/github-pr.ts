import { spawn } from "node:child_process";
import { createRedactor } from "../security.js";
export type DraftPrStatus = "existing_draft" | "created_draft" | "blocked" | "unknown" | "existing_non_draft";
export interface DraftPrResult {
  readonly status: DraftPrStatus;
  readonly branch: string;
  readonly base: string;
  readonly url?: string;
  readonly reason?: string;
}
export interface DraftPrRequest {
  readonly owner: string;
  readonly repository: string;
  readonly headBranch: string;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
  /** True only after the owner explicitly authorizes the live PR integration test. */
  readonly authorizeCreate?: boolean;
}
export interface GitHubCommandRunner {
  run(args: readonly string[], cwd?: string, stdin?: string): Promise<string>;
}

class GhCommandRunner implements GitHubCommandRunner {
  async run(args: readonly string[], cwd?: string, stdin?: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = spawn("gh", [...args], { ...(cwd ? { cwd } : {}), stdio: ["pipe", "pipe", "ignore"] });
      let stdout = "";
      let bytes = 0;
      const timer = setTimeout(() => child.kill("SIGKILL"), 30_000);
      child.stdout.on("data", (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > 2 * 1024 * 1024) child.kill("SIGKILL");
        else stdout += chunk.toString("utf8");
      });
      child.once("error", () => { clearTimeout(timer); reject(new Error("GitHub CLI operation failed")); });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (code === 0) resolve(stdout.trim()); else reject(new Error("GitHub CLI operation failed"));
      });
      child.stdin.end(stdin ?? "");
    });
  }
}

/** Idempotent read-first draft-PR client. It never pushes, commits, merges, or marks a PR ready. */
export class GitHubDraftPrClient {
  readonly #runner: GitHubCommandRunner;
  readonly #redact: (value: unknown) => string;
  constructor(runner: GitHubCommandRunner = new GhCommandRunner(), knownSecrets: readonly string[] = []) {
    this.#runner = runner;
    this.#redact = createRedactor(knownSecrets);
  }

  async createOrFindDraft(request: DraftPrRequest, cwd?: string): Promise<DraftPrResult> {
    validateRequest(request);
    const baseResult = { branch: request.headBranch, base: request.baseBranch };
    const endpoint = `repos/${request.owner}/${request.repository}/pulls?state=open&head=${encodeURIComponent(`${request.owner}:${request.headBranch}`)}&base=${encodeURIComponent(request.baseBranch)}&per_page=100`;
    try {
      const raw = await this.#runner.run(["api", endpoint], cwd);
      const existing = parsePullRequests(JSON.parse(raw) as unknown).find((item) => item.head.ref === request.headBranch && item.base.ref === request.baseBranch);
      if (existing) {
        return existing.draft
          ? { ...baseResult, status: "existing_draft", url: existing.html_url }
          : { ...baseResult, status: "existing_non_draft", url: existing.html_url, reason: "matching pull request already exists and is not a draft; no state changed" };
      }
      if (!request.authorizeCreate) return { ...baseResult, status: "blocked", reason: "draft PR creation requires explicit live-integration authorization" };
      const body = this.#redact(request.body);
      const title = this.#redact(request.title);
      const url = await this.#runner.run([
        "pr", "create", "--repo", `${request.owner}/${request.repository}`,
        "--draft", "--head", request.headBranch, "--base", request.baseBranch,
        "--title", title, "--body-file", "-", "--no-maintainer-edit",
      ], cwd, body);
      if (!/^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/\d+\/?$/.test(url)) {
        return { ...baseResult, status: "unknown", reason: "GitHub did not return a valid draft PR URL; inspect the head branch before retrying" };
      }
      return { ...baseResult, status: "created_draft", url };
    } catch {
      return { ...baseResult, status: "unknown", reason: "GitHub PR state is uncertain; inspect the branch and existing PR before retrying" };
    }
  }
}

interface PullRequestRecord {
  readonly html_url: string;
  readonly draft: boolean;
  readonly head: { readonly ref: string };
  readonly base: { readonly ref: string };
}
function parsePullRequests(value: unknown): PullRequestRecord[] {
  if (!Array.isArray(value)) throw new Error("GitHub PR response is not a list");
  const records: PullRequestRecord[] = [];
  for (const row of value) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) throw new Error("invalid GitHub PR record");
    const candidate = row as Record<string, unknown>;
    const head = candidate.head;
    const base = candidate.base;
    if (typeof candidate.html_url !== "string" || typeof candidate.draft !== "boolean" ||
        typeof head !== "object" || head === null || Array.isArray(head) || typeof (head as Record<string, unknown>).ref !== "string" ||
        typeof base !== "object" || base === null || Array.isArray(base) || typeof (base as Record<string, unknown>).ref !== "string") {
      throw new Error("invalid GitHub PR record");
    }
    records.push({ html_url: candidate.html_url, draft: candidate.draft, head: { ref: (head as Record<string, unknown>).ref as string }, base: { ref: (base as Record<string, unknown>).ref as string } });
  }
  return records;
}
function validateRequest(request: DraftPrRequest): void {
  const segment = /^[A-Za-z0-9_.-]+$/;
  if (!segment.test(request.owner) || request.owner === "." || request.owner === "..") throw new Error("invalid GitHub owner");
  if (!segment.test(request.repository) || request.repository === "." || request.repository === "..") throw new Error("invalid GitHub repository");
  for (const [name, branch] of [["head", request.headBranch], ["base", request.baseBranch]] as const) {
    if (!branch || branch.startsWith("-") || /[\0\r\n]/.test(branch) || branch.includes("..")) throw new Error(`invalid ${name} branch`);
  }
  if (!request.title.trim() || !request.body.trim()) throw new Error("draft PR title and body are required");
}
