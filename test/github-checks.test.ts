import assert from "node:assert/strict";
import test from "node:test";
import { GhCliChecksSource, GitHubChecksSonarReader, type GitHubChecksSource } from "../src/integrations/github-checks.js";

const now = () => new Date("2026-12-21T12:00:00.000Z");
const sonarRun = (overrides: Record<string, unknown> = {}) => ({
  name: "SonarCloud Code Analysis", head_sha: "a".repeat(40), status: "completed", conclusion: "failure", app: { slug: "sonarqubecloud" },
  details_url: "https://sonarcloud.io/dashboard?id=team_repo", output: { title: "Quality Gate failed", summary: "Failed conditions" }, ...overrides,
});
class FakeChecks implements GitHubChecksSource {
  readonly responses: unknown[];
  readonly requests: Array<readonly [string, string, string]> = [];
  constructor(responses: readonly unknown[]) { this.responses = [...responses]; }
  async getCheckRuns(owner: string, repository: string, headSha: string): Promise<unknown> {
    this.requests.push([owner, repository, headSha]);
    const next = this.responses.shift();
    if (next instanceof Error) throw next;
    return next;
  }
}

test("GitHub Checks provide a real explicit Sonar quality-gate result for a commit", async () => {
  const source = new FakeChecks([{ check_runs: [sonarRun()] }]);
  const reader = new GitHubChecksSonarReader(source, now);
  const result = await reader.readPullRequestGate("Sri-Karthikeya", "driftcourt", "a".repeat(40), "17");
  assert.equal(result.status, "FAILED");
  assert.equal(result.link, "https://sonarcloud.io/dashboard?id=team_repo");
  assert.deepEqual(source.requests, [["Sri-Karthikeya", "driftcourt", "a".repeat(40)]]);
});

test("only an explicit completed passed gate becomes PASSED", async () => {
  const source = new FakeChecks([{ check_runs: [sonarRun({ head_sha: "b".repeat(40), conclusion: "success", output: { title: "Quality Gate passed", summary: "Passed" } })] }]);
  const result = await new GitHubChecksSonarReader(source, now).readPullRequestGate("owner", "repo", "b".repeat(40), "9");
  assert.equal(result.status, "PASSED");
});

test("mismatched-SHA, missing, pending, non-Sonar and ambiguous checks never pass", async () => {
  const missing = new FakeChecks([{ check_runs: [] }]);
  assert.equal((await new GitHubChecksSonarReader(missing, now).readPullRequestGate("owner", "repo", "c".repeat(40), "1")).status, "NOT_COMPUTED");
  const mismatched = new FakeChecks([{ check_runs: [sonarRun({ head_sha: "e".repeat(40), conclusion: "success", output: { title: "Quality Gate passed", summary: "Passed" } })] }]);
  assert.equal((await new GitHubChecksSonarReader(mismatched, now).readPullRequestGate("owner", "repo", "c".repeat(40), "1")).status, "NOT_COMPUTED");
  const pending = new FakeChecks([{ check_runs: [sonarRun({ status: "in_progress", conclusion: null })] }]);
  assert.equal((await new GitHubChecksSonarReader(pending, now).readPullRequestGate("owner", "repo", "c".repeat(40), "1")).status, "NOT_COMPUTED");
  const ambiguous = new FakeChecks([{ check_runs: [sonarRun({ head_sha: "c".repeat(40), conclusion: "success", output: { title: "SonarCloud Code Analysis", summary: "Completed" } })] }]);
  assert.equal((await new GitHubChecksSonarReader(ambiguous, now).readPullRequestGate("owner", "repo", "c".repeat(40), "1")).status, "NOT_COMPUTED");
  const duplicate = new FakeChecks([{ check_runs: [
    sonarRun({ head_sha: "c".repeat(40), conclusion: "success", output: { title: "Quality Gate passed", summary: "Passed" } }),
    sonarRun({ head_sha: "c".repeat(40), conclusion: "failure", output: { title: "Quality Gate failed", summary: "Failed" } }),
  ] }]);
  assert.equal((await new GitHubChecksSonarReader(duplicate, now).readPullRequestGate("owner", "repo", "c".repeat(40), "1")).status, "NOT_COMPUTED");
});

test("GitHub API failures and malformed data are safely NOT_COMPUTED", async () => {
  const failed = new FakeChecks([new Error("private transport error")]);
  const result = await new GitHubChecksSonarReader(failed, now).readPullRequestGate("owner", "repo", "d".repeat(40), "3");
  assert.equal(result.status, "NOT_COMPUTED");
  assert.doesNotMatch(JSON.stringify(result), /private transport error/);
  const malformed = new FakeChecks([{ nope: [] }]);
  assert.equal((await new GitHubChecksSonarReader(malformed, now).readPullRequestGate("owner", "repo", "d".repeat(40), "3")).status, "NOT_COMPUTED");
});

test("GitHub CLI source rejects path injection in owner/repository/SHA", async () => {
  const source = new GhCliChecksSource();
  await assert.rejects(source.getCheckRuns("owner/other", "repo", "a".repeat(40)), /owner/);
  await assert.rejects(source.getCheckRuns("owner", "repo", "../branch"), /headSha/);
});
