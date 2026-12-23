import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export interface EvidenceInput {
  readonly statePath: string;
  readonly sessionId: string;
  readonly workspace: string;
  readonly requireShellRecord: boolean;
  readonly mainCheckout?: string;
}

/** Empty means the persisted Tirion metadata and native audit agree with the required boundary. */
export async function verifyTirionEvidence(input: EvidenceInput): Promise<string[]> {
  if (!/^sess_[a-f0-9]{16}$/.test(input.sessionId)) return ["invalid runtime session ID"];
  if (!isAbsolute(input.statePath) || !isAbsolute(input.workspace)) return ["evidence state path and workspace must be absolute"];
  try {
    const workspace = await realpath(input.workspace);
    if (workspace !== resolve(input.workspace)) return ["workspace path is not canonical"];
    const metadataPath = join(input.statePath, "state/sessions", input.sessionId, "metadata.json");
    const auditPath = join(input.statePath, "state/audit/shell.jsonl");
    const metadata: unknown = JSON.parse(await readFile(metadataPath, "utf8"));
    const text = await readFile(auditPath, "utf8").catch((error: unknown) => {
      if (!input.requireShellRecord && (error as NodeJS.ErrnoException).code === "ENOENT") return "";
      throw error;
    });
    const records = text.split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as unknown)
      .filter((record) => object(record)?.session_id === input.sessionId);
    return checkTirionEvidence({ ...input, workspace }, metadata, records);
  } catch {
    return ["evidence is missing, malformed, or unreadable"];
  }
}

export function checkTirionEvidence(input: EvidenceInput, metadataValue: unknown, records: readonly unknown[]): string[] {
  if (!/^sess_[a-f0-9]{16}$/.test(input.sessionId)) return ["invalid runtime session ID"];
  if (!isAbsolute(input.statePath) || !isAbsolute(input.workspace)) return ["evidence state path and workspace must be absolute"];
  const failures: string[] = [];
  const need = (condition: boolean, reason: string): void => { if (!condition) failures.push(reason); };
  const metadata = object(metadataValue);
  const snapshot = object(metadata?.permission_diagnostics);
  const policy = object(snapshot?.policy);
  const sandbox = object(policy?.shell_sandbox);
  need(metadata !== undefined, "session metadata is not an object");
  need(metadata?.session_id === input.sessionId, "session ID mismatch");
  for (const key of ["cwd", "workspace_root", "repo_root"]) need(metadata?.[key] === input.workspace, `${key} is not the task clone`);
  need(metadata?.status === "completed", "session did not complete");
  for (const key of ["shell", "web", "mcp", "git", "compiler", "destructive"]) need(policy?.[key] === "Deny", `${key} is not denied`);
  need(sandbox?.mode === "Required", "sandbox is not Required");
  need(sandbox?.network_isolation_policy === "DenyByDefault", "network is not denied by default");
  need(sandbox?.audit_log_mode === "all", "audit does not record everything");
  for (const key of ["additional_write_roots", "path_grants", "unsandboxed_commands"]) need(empty(sandbox?.[key]), `sandbox ${key} is not empty`);
  for (const key of ["rule_entries", "path_grants", "network_grants", "learned_approvals"]) need(empty(snapshot?.[key]), `session ${key} is not empty`);
  const rules = Array.isArray(policy?.rule_entries) ? policy.rule_entries.map(object).filter((rule): rule is Record<string, unknown> => rule !== undefined) : [];
  need(rules.some((rule) => rule.name === "Net" && rule.pattern === "*" && rule.action === "Deny"), "Net(*) deny rule is missing");
  need(!rules.some((rule) => rule.name === "Net" && rule.action === "Allow"), "a network allow rule overrides the deny boundary");
  for (const rule of rules) {
    if ((rule.name === "Edit" || rule.name === "Write") && typeof rule.pattern === "string" && rule.action === "Allow") {
      const target = rulePath(rule.pattern);
      if (target && !within(input.workspace, target)) need(false, `write permission rule targets outside the task clone: ${rule.pattern}`);
    }
  }
  if (input.mainCheckout && isAbsolute(input.mainCheckout)) {
    const main = resolve(input.mainCheckout);
    need(!within(main, input.workspace) && !within(input.workspace, main), "task clone overlaps the main checkout");
  }
  need(!input.requireShellRecord || records.length > 0, "no native shell audit record for this session");
  for (const value of records) {
    const record = object(value);
    const box = object(record?.sandbox);
    need(record?.session_id === input.sessionId, "audit session ID mismatch");
    need(box?.backend === "linux-bwrap" && box.mode === "required", "a command ran without the required sandbox");
    need(box?.network === "denied", "a command had network access");
    need(box?.filesystem === "enforced", "filesystem limits were not enforced");
    const auditPathGrants = box?.path_grants;
    need(auditPathGrants === undefined || empty(auditPathGrants), "audit record contains a path grant or malformed path-grant data");
    need(Array.isArray(box?.write_roots) && box.write_roots.every((root) => typeof root === "string" && within(input.workspace, root)), "a write root is outside the task clone or unreadable");
  }
  return failures;
}

function rulePath(pattern: string): string | undefined {
  const value = pattern.replace(/^(?:file|dir):/, "");
  if (!isAbsolute(value)) return undefined;
  const wildcard = value.search(/[?*[]/);
  return resolve(wildcard < 0 ? value : value.slice(0, value.lastIndexOf("/", wildcard) + 1));
}
function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function empty(value: unknown): boolean { return Array.isArray(value) && value.length === 0; }
function within(root: string, path: string): boolean {
  if (!isAbsolute(root) || !isAbsolute(path)) return false;
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
