import assert from "node:assert/strict";
import test from "node:test";
import { SonarQubeClient } from "../src/integrations/sonarqube.js";

const now = () => new Date("2026-12-21T12:00:00.000Z");
const response = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("SonarQube maps only an explicit OK quality gate to PASSED", async () => {
  const client = new SonarQubeClient({ token: "read-only-token", now, fetcher: async () => response(200, { projectStatus: { status: "OK" } }) });
  assert.deepEqual(await client.readPullRequestGate("team:repo", "42"), {
    status: "PASSED", projectKey: "team:repo", pullRequest: "42", checkedAt: "2026-12-21T12:00:00.000Z",
  });
});

test("failed and uncomputed SonarQube states never pass", async () => {
  const failed = new SonarQubeClient({ token: "read-only-token", now, fetcher: async () => response(200, { projectStatus: { status: "ERROR" } }) });
  assert.equal((await failed.readPullRequestGate("project", "7")).status, "FAILED");
  const pending = new SonarQubeClient({ token: "read-only-token", now, fetcher: async () => response(200, { projectStatus: { status: "NONE" } }) });
  assert.equal((await pending.readPullRequestGate("project", "7")).status, "NOT_COMPUTED");
  const denied = new SonarQubeClient({ token: "read-only-token", now, fetcher: async () => response(403, {}) });
  assert.equal((await denied.readPullRequestGate("project", "7")).status, "NOT_COMPUTED");
});

test("missing token, malformed responses, and request errors fail closed without exposing credentials", async () => {
  const missing = new SonarQubeClient({ now });
  assert.equal((await missing.readPullRequestGate("project", "7")).status, "NOT_COMPUTED");
  const token = "sonar-secret-token";
  const malformed = new SonarQubeClient({ token, now, fetcher: async () => response(200, { wrong: true }) });
  const result = await malformed.readPullRequestGate("project", "7");
  assert.equal(result.status, "NOT_COMPUTED");
  assert.doesNotMatch(JSON.stringify(result), new RegExp(token));
  const unavailable = new SonarQubeClient({ token, now, fetcher: async () => { throw new Error(token); } });
  const error = await unavailable.readPullRequestGate("project", "7");
  assert.equal(error.status, "NOT_COMPUTED");
  assert.doesNotMatch(JSON.stringify(error), new RegExp(token));
});

test("SonarQube requests are GET-only and keep credentials in an authorization header", async () => {
  let seen: Request | URL | string | undefined;
  let init: RequestInit | undefined;
  const token = "runtime-read-token";
  const client = new SonarQubeClient({ token, baseUrl: "https://sonarcloud.io/", now, fetcher: async (input, options) => {
    seen = input;
    init = options;
    return response(200, { projectStatus: { status: "OK" } });
  } });
  await client.readPullRequestGate("team:repo", "42");
  assert.ok(seen instanceof URL);
  assert.equal(seen.searchParams.get("projectKey"), "team:repo");
  assert.equal(seen.searchParams.get("pullRequest"), "42");
  assert.equal(init?.method, "GET");
  assert.equal((init?.headers as Record<string, string>).authorization, `Basic ${Buffer.from(`${token}:`).toString("base64")}`);
  assert.equal(seen.href.includes(token), false);
});

test("SonarQube rejects unsafe base URLs and invalid timeouts", () => {
  assert.throws(() => new SonarQubeClient({ baseUrl: "http://sonar.example" }), /HTTPS/);
  assert.throws(() => new SonarQubeClient({ timeoutMs: 0 }), /timeoutMs/);
});

test("invalid input does not call SonarQube and timed-out requests remain NOT_COMPUTED", async () => {
  let calls = 0;
  const token = "read-only-token";
  const client = new SonarQubeClient({ token, now, fetcher: async () => {
    calls += 1;
    throw new DOMException("timed out", "TimeoutError");
  } });
  const missing = await client.readPullRequestGate(" ", "42");
  assert.equal(missing.status, "NOT_COMPUTED");
  assert.equal(calls, 0);
  const timedOut = await client.readPullRequestGate("project", "42");
  assert.equal(timedOut.status, "NOT_COMPUTED");
  assert.match(timedOut.reason ?? "", /timed out/);
  assert.equal(calls, 1);
});
