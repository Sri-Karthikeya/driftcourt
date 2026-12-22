import assert from "node:assert/strict";
import test from "node:test";
import { GitHubDraftPrClient, type GitHubCommandRunner } from "../src/integrations/github-pr.js";

class FakeGh implements GitHubCommandRunner {
  readonly calls: Array<{ args: readonly string[]; cwd?: string; stdin?: string }> = [];
  readonly responses: string[];
  constructor(responses: readonly string[]) { this.responses = [...responses]; }
  async run(args: readonly string[], cwd?: string, stdin?: string): Promise<string> {
    this.calls.push({ args, ...(cwd ? { cwd } : {}), ...(stdin !== undefined ? { stdin } : {}) });
    const next = this.responses.shift();
    if (next === undefined) throw new Error("unexpected command");
    return next;
  }
}
const request = { owner: "owner", repository: "repo", headBranch: "driftcourt/abc123", baseBranch: "main", title: "Preserve the approved change", body: "Validation passed. No cluster changes were made." };

test("existing draft PR is reconciled without a second create", async () => {
  const gh = new FakeGh([JSON.stringify([{ html_url: "https://github.com/owner/repo/pull/12", draft: true, head: { ref: request.headBranch }, base: { ref: "main" } }])]);
  const result = await new GitHubDraftPrClient(gh).createOrFindDraft(request, "/tmp/task-worktree");
  assert.equal(result.status, "existing_draft");
  assert.equal(result.url, "https://github.com/owner/repo/pull/12");
  assert.equal(gh.calls.length, 1);
});

test("creation is blocked by default and never calls GitHub write endpoints", async () => {
  const gh = new FakeGh(["[]"]);
  const result = await new GitHubDraftPrClient(gh).createOrFindDraft(request);
  assert.equal(result.status, "blocked");
  assert.equal(gh.calls.length, 1);
  assert.equal(gh.calls[0]?.args[0], "api");
});

test("authorized creation uses only draft mode and an explicit head/base; failures remain unknown", async () => {
  const gh = new FakeGh(["[]", "https://github.com/owner/repo/pull/99"]);
  const result = await new GitHubDraftPrClient(gh).createOrFindDraft({ ...request, authorizeCreate: true }, "/tmp/task-worktree");
  assert.equal(result.status, "created_draft");
  const create = gh.calls[1]?.args ?? [];
  assert.ok(create.includes("--draft"));
  assert.ok(create.includes("--head"));
  assert.ok(create.includes(request.headBranch));
  assert.ok(create.includes("--base"));
  assert.equal(create.includes("--fill"), false);
  assert.ok(create.includes("--body-file"));
  assert.ok(create.includes("-"));
  assert.equal(gh.calls[1]?.stdin, request.body);
  assert.equal(create.some((argument) => argument.includes("merge")), false);
  const uncertainGh = new FakeGh(["[]", "created but response lost"]);
  const uncertain = await new GitHubDraftPrClient(uncertainGh).createOrFindDraft({ ...request, authorizeCreate: true });
  assert.equal(uncertain.status, "unknown");
});

test("non-draft matching PR is not silently modified and credentials are redacted from body", async () => {
  const existing = new FakeGh([JSON.stringify([{ html_url: "https://github.com/owner/repo/pull/5", draft: false, head: { ref: request.headBranch }, base: { ref: "main" } }])]);
  const found = await new GitHubDraftPrClient(existing).createOrFindDraft(request);
  assert.equal(found.status, "existing_non_draft");
  const gh = new FakeGh(["[]", "https://github.com/owner/repo/pull/6"]);
  const token = "ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890abcdef";
  await new GitHubDraftPrClient(gh, [token]).createOrFindDraft({ ...request, body: `Token ${token}`, authorizeCreate: true });
  const args = gh.calls[1]?.args ?? [];
  assert.equal(args.includes(token), false);
  assert.equal(gh.calls[1]?.stdin?.includes(token), false);
  assert.equal(gh.calls[1]?.stdin, "Token [REDACTED]");
});
