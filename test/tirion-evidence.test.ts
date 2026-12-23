import assert from "node:assert/strict";
import test from "node:test";
import { checkTirionEvidence, type EvidenceInput } from "../src/integrations/tirion-evidence.js";

const workspace = "/home/sri/driftcourt-tasks/iso1";
const mainCheckout = "/home/sri/projects/driftcourt";
const sessionId = "sess_1675b98e0d96ff94";
const input: EvidenceInput = { statePath: "/tmp/state", sessionId, workspace, mainCheckout, requireShellRecord: true };
function fixture() {
  const metadata = {
    session_id: sessionId, status: "completed", cwd: workspace, workspace_root: workspace, repo_root: workspace,
    permission_diagnostics: {
      policy: {
        shell: "Deny", web: "Deny", mcp: "Deny", git: "Deny", compiler: "Deny", destructive: "Deny",
        shell_sandbox: { mode: "Required", network_isolation_policy: "DenyByDefault", audit_log_mode: "all", additional_write_roots: [], path_grants: [], unsandboxed_commands: [] },
        rule_entries: [{ name: "Net", pattern: "*", action: "Deny" }],
      },
      rule_entries: [], path_grants: [], network_grants: [], learned_approvals: [],
    },
  };
  const record = { session_id: sessionId, sandbox: { backend: "linux-bwrap", mode: "required", network: "denied", filesystem: "enforced", write_roots: [] } };
  return { metadata, record };
}

test("accepts a completed exact-session probe with enforced sandbox and no external write roots", () => {
  const { metadata, record } = fixture();
  assert.deepEqual(checkTirionEvidence(input, metadata, [record]), []);
});

test("rejects main-checkout write roots and explicit audit path grants", () => {
  const { metadata, record } = fixture();
  const granted = { ...record, sandbox: { ...record.sandbox, path_grants: [`file:${mainCheckout}/.isolation-canary`] } };
  const failures = checkTirionEvidence(input, metadata, [granted]);
  assert.ok(failures.some((failure) => failure.includes("audit record contains a path grant")));
  const outsideRoot = { ...record, sandbox: { ...record.sandbox, write_roots: [mainCheckout] } };
  assert.ok(checkTirionEvidence(input, metadata, [outsideRoot]).some((failure) => failure.includes("write root is outside")));
});

test("rejects a policy allow rule that names a main-checkout file", () => {
  const { metadata, record } = fixture();
  const policy = metadata.permission_diagnostics.policy;
  policy.rule_entries.push({ name: "Edit", pattern: `${mainCheckout}/.isolation-canary`, action: "Allow" });
  assert.ok(checkTirionEvidence(input, metadata, [record]).some((failure) => failure.includes("write permission rule targets outside")));
});

test("rejects missing audit records, mismatched session IDs and malformed runtime IDs", () => {
  const { metadata, record } = fixture();
  assert.ok(checkTirionEvidence(input, metadata, []).some((failure) => failure.includes("no native shell audit")));
  assert.ok(checkTirionEvidence(input, { ...metadata, session_id: "sess_2c8774f259e67513" }, [record]).some((failure) => failure.includes("session ID mismatch")));
  assert.ok(checkTirionEvidence({ ...input, sessionId: "driftcourt-task-a" }, metadata, [record]).some((failure) => failure.includes("invalid runtime session ID")));
});
