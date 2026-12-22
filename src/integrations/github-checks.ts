import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { z } from "zod";
import type { SonarGateResult } from "./sonarqube.js";

const execFile = promisify(execFileCallback);
const checksResponseSchema = z.object({
  check_runs: z.array(z.object({
    name: z.string(),
    head_sha: z.string().optional(),
    status: z.string(),
    conclusion: z.string().nullable().optional(),
    details_url: z.string().url().optional(),
    app: z.object({ slug: z.string() }),
    output: z.object({ title: z.string().nullable().optional(), summary: z.string().nullable().optional() }).optional(),
  }).passthrough()),
}).passthrough();

export interface GitHubChecksSource {
  getCheckRuns(owner: string, repository: string, headSha: string): Promise<unknown>;
}

export class GhCliChecksSource implements GitHubChecksSource {
  readonly #binary: string;
  readonly #timeoutMs: number;
  constructor(binary = "gh", timeoutMs = 20_000) {
    this.#binary = binary;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1) throw new Error("timeoutMs must be a positive safe integer");
    this.#timeoutMs = timeoutMs;
  }

  async getCheckRuns(owner: string, repository: string, headSha: string): Promise<unknown> {
    validateSegment(owner, "owner");
    validateSegment(repository, "repository");
    if (!/^[a-f0-9]{7,64}$/i.test(headSha)) throw new Error("headSha must be a hexadecimal Git commit SHA");
    try {
      const { stdout } = await execFile(this.#binary, ["api", `repos/${owner}/${repository}/commits/${headSha}/check-runs`], {
        encoding: "utf8", timeout: this.#timeoutMs, maxBuffer: 2 * 1024 * 1024,
      });
      return JSON.parse(stdout) as unknown;
    } catch {
      throw new Error("GitHub check runs could not be read");
    }
  }
}

/** Uses only explicit Sonar quality-gate text from a matching GitHub Check Run. */
export class GitHubChecksSonarReader {
  readonly #source: GitHubChecksSource;
  readonly #now: () => Date;
  constructor(source: GitHubChecksSource = new GhCliChecksSource(), now: () => Date = () => new Date()) {
    this.#source = source;
    this.#now = now;
  }

  async readPullRequestGate(owner: string, repository: string, headSha: string, pullRequest: string): Promise<SonarGateResult> {
    const resultBase = { projectKey: `${owner}/${repository}`, pullRequest, checkedAt: this.#now().toISOString() };
    try {
      const parsed = checksResponseSchema.safeParse(await this.#source.getCheckRuns(owner, repository, headSha));
      if (!parsed.success) return { ...resultBase, status: "NOT_COMPUTED", reason: "GitHub Checks response did not match the expected shape" };
      const matching = parsed.data.check_runs.filter((item) => /sonar(?:cloud|qube)/i.test(item.name) && item.head_sha?.toLowerCase() === headSha.toLowerCase() && ["sonarqubecloud", "sonarqube"].includes(item.app.slug.toLowerCase()));
      if (matching.length === 0) return { ...resultBase, status: "NOT_COMPUTED", reason: "no matching Sonar quality-gate check exists for this commit" };
      if (matching.length !== 1) return { ...resultBase, status: "NOT_COMPUTED", reason: "multiple Sonar quality-gate checks match this commit" };
      const check = matching[0]!;
      const title = check.output?.title?.trim() ?? "";
      const summary = check.output?.summary?.trim() ?? "";
      const text = `${title}\n${summary}`;
      const failed = /quality\s*gate\s*failed/i.test(text) || /failed conditions/i.test(summary);
      const passed = /quality\s*gate\s*passed/i.test(text);
      const link = check.details_url;
      const withLink = link ? { link } : {};
      if (check.status !== "completed") return { ...resultBase, status: "NOT_COMPUTED", reason: "Sonar quality-gate check is still running", ...withLink };
      if (failed && check.conclusion === "failure") return { ...resultBase, status: "FAILED", reason: "GitHub Check reports a failed Sonar quality gate", ...withLink };
      if (passed && check.conclusion === "success") return { ...resultBase, status: "PASSED", ...withLink };
      return { ...resultBase, status: "NOT_COMPUTED", reason: "GitHub Check does not explicitly establish a passed or failed quality gate", ...withLink };
    } catch {
      return { ...resultBase, status: "NOT_COMPUTED", reason: "GitHub Checks could not be read" };
    }
  }
}

function validateSegment(value: string, label: string): void {
  if (!/^[A-Za-z0-9_.-]+$/.test(value) || value === "." || value === "..") throw new Error(`invalid GitHub ${label}`);
}
