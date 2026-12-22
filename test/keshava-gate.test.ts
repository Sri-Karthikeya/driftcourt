import assert from "node:assert/strict";
import test from "node:test";
import { GitHubChecksFirstSonarReader } from "../src/integrations/keshava.js";
import { SonarQubeClient } from "../src/integrations/sonarqube.js";
import type { KeshavaSonarGatePort } from "../src/integrations/keshava.js";
import type { SonarGateResult } from "../src/integrations/sonarqube.js";

const notComputed: SonarGateResult = { status: "NOT_COMPUTED", projectKey: "owner/repo", pullRequest: "12", checkedAt: "2026-12-21T00:00:00.000Z", reason: "no GitHub check yet" };
const passed: SonarGateResult = { status: "PASSED", projectKey: "org_project", pullRequest: "12", checkedAt: "2026-12-21T00:00:00.000Z" };

test("GitHub Checks are primary; a configured read-only Sonar client is used only when checks cannot compute", async () => {
  let directCalls = 0;
  const direct = new SonarQubeClient({
    baseUrl: "https://sonarcloud.io", token: "read-only-test-token",
    fetcher: async () => { directCalls += 1; return new Response(JSON.stringify({ projectStatus: { status: "OK" } }), { status: 200 }); },
  });
  const github: KeshavaSonarGatePort = { async readPullRequestGate() { return notComputed; } };
  const reader = new GitHubChecksFirstSonarReader(github, direct, "org_project");
  const result = await reader.readPullRequestGate("owner", "repo", "a".repeat(40), "12");
  assert.equal(result.status, "PASSED");
  assert.equal(result.projectKey, "org_project");
  assert.equal(directCalls, 1);
  const explicitGithubPass: KeshavaSonarGatePort = { async readPullRequestGate() { return passed; } };
  const preferred = new GitHubChecksFirstSonarReader(explicitGithubPass, direct, "org_project");
  assert.equal((await preferred.readPullRequestGate("owner", "repo", "a".repeat(40), "12")).status, "PASSED");
  assert.equal(directCalls, 1);
});

test("without a runtime Sonar client, NOT_COMPUTED GitHub state remains NOT_COMPUTED", async () => {
  const reader = new GitHubChecksFirstSonarReader({ async readPullRequestGate() { return notComputed; } });
  assert.equal((await reader.readPullRequestGate("owner", "repo", "a".repeat(40), "12")).status, "NOT_COMPUTED");
});
