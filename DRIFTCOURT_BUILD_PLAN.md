# DriftCourt — Build Plan (Revision 3.1)

**Status: consolidated engineering-plan revision; awaiting owner approval.** This is the sole authoritative build plan. Do not begin Phase 0 or application coding until the owner approves Revision 3.1. Build only in the active sequence in Section 16. Verify every MUST-VERIFY item against version-matched official documentation and installed interfaces before relying on it. Do not commit or push without separate authorization.

**Scope:** plan the evidence-driven Kubernetes drift governance product and its real Omega/Tirion/SonarQube integrations. Initial supported installation targets are Ubuntu 24.04 and Ubuntu 24.04 under WSL2; all other platforms remain unsupported until clean-install and recovery qualification. Product runs accept any valid user-configured finite duration and a supported continuous mode; the hackathon's separate unattended six-hour evidence run is a submission criterion, not a fixed runtime setting. No application implementation is authorized by this document.

**Revision 3.1 verification labels:** **VERIFIED-LOCAL** means observed in this workspace/runtime on 2026-12-20; **VERIFIED-OFFICIAL** means present on the official event/vendor page fetched on that date; **OBSERVED** means evidence is indirect; **MUST-VERIFY** means not established, environment/plan dependent, or requires a live test. Re-check at implementation time. Never promote an assumption to a fact without recording evidence in `docs/INTEGRATION_FINDINGS.md`.

**Baseline inspected in full:** Revision 2, all 808 lines/22 sections. Local repository state is a documentation-and-dependency skeleton: package.json declares `@future-agi/omega-core`, `omega-sdk`, `omega-memory` with `^1.8.3`; lockfile and installed top-level packages resolve to 1.8.3. `npm test` is a placeholder that deliberately exits 1. Do not present prior Revision 2 VERIFIED statements as independently confirmed unless stated below.

**Verified locally:** Node v22.24.0, npm 10.9.9, Git 2.43.0; Omega CLI 1.8.3; Tirion 0.5.0.983+a793bae22837; top-level installed Omega packages and lockfile versions are 1.8.3. Tirion's actual help identifies `--prompt`, `--prompt-permission-mode` (`auto-approve-ask`, `allow-and-record`, `fail-on-ask`), `--format result-json`, `--timeout`, plus sessions/service commands. Exact result schema, safe unattended permission configuration, task/session recovery contract, and Omega SDK durable workflow APIs remain MUST-VERIFY from targeted installed declarations and tests. The project working tree contains untracked plan/instruction/dependency files; do not treat it as a clean submitted repo.

**Verified official event page and rules:** Night Shift is Dec 17–23, 2026 (IST); required submission evidence includes a public GitHub repository created during event, open-source license, README/no committed secrets, Tirion as build tool, agents running on Omega, unchanged passing SonarQube Cloud main-branch gate, an unattended run of at least six hours with timestamped log, pull-the-plug recovery, demo video ≤3 minutes showing Tirion/agents/recovery, and event feedback form. No fake logs, staged demos, or recycled projects; employer code/data/secrets prohibited. This event run evidence MUST NOT constrain product duration. The event page also permits planning beforehand but requires code, agents and Sonar project created during event.

**Official reference status:** current official Omega durability documentation describes distinct workflow checkpoints/run stores, durable runs, runtime journals, journaled epochs, work queues and governed processes. Those public docs do not prove compatibility with installed Omega 1.8.3. They warn that a governed runtime alone does not resume a killed agent process; use an appropriate workflow/checkpoint mechanism. Tirion official site confirms headless `--prompt`, JSON result output, timeout and dedicated CI permission mode; exact installed behavior still requires tests. SonarQube Cloud official docs confirm CI/PR code analysis and quality gates; plan-specific branch/PR availability, exact APIs and token scopes remain MUST-VERIFY. Some earlier cookbook/API URLs returned 404; do not infer recipes from URL names.

## Revision 3.1 change summary
Revision 3.1 consolidates Revision 3 while preserving valid product, security, evidence and verdict requirements. It compares Omega durability primitives instead of assuming interchangeability; defines active runtime versus downtime and `UNKNOWN` external effects; separates interactive development Tirion from restricted runtime tasks; makes task feature branches the only writable Git target; limits initial supported platforms to Ubuntu 24.04/WSL2; adds setup/start agent-name selection; keeps deterministic RUDRA as the no-paid-provider baseline; moves checkpoints/raw artifacts into private state and restricts public logs to sanitized evidence; implements Discord/Telegram first and defers other adapters; separates Phase 1 recovery proof from Phase 2 setup/security; expands tests; records npm and the existing Tirion trace setting without asking to change it; and marks the prior duplicate phase sequence non-active so Section 16 has one authoritative sequence. No application, dependency, credential or configuration change is authorized.

---

## Revision 3 historical change summary (superseded by Revision 3.1)
- Reordered work so architectural/API feasibility, threat model, product skeleton, and a minimal genuine Omega collaboration/recovery spike are proven before expanding agent implementation. Removed the contradiction that put durable Omega/CLI work after KESHAVA and after reporting.
- Made duration fully user-controlled: finite duration accepts a validated positive duration within platform/runtime limits, or continuous-until-stop; no baked-in six-hour product minimum. Keep an independently timestamped event qualification run of ≥6 hours only when collecting hackathon evidence.
- Replaced assumed Omega APIs/`durability: sync` claims with an adapter boundary and MUST-VERIFY evidence gates. A durable Omega workflow is required, but checkpoints alone do not guarantee exactly-once external effects.
- Added explicit actual GARUDA → RUDRA → KESHAVA typed handoffs and execution-proof requirements; internal IDs remain stable while user names are snapshotted per run.
- Elevated crash-consistent state, step journal/outbox, lease/lock, restart reconciliation, safe retry and downtime accounting to acceptance criteria across every agent and external side effect.
- Distinguished verified local installation facts and official event facts from unverified provider/API, plan, capability and compatibility claims; removed unsourced statements as guarantees.
- Preserved valid Revision 2 product, Kubernetes safety, policy, privacy, provider replaceability, Tirion isolation, Sonar quality gate, report, channel and installation requirements, while making optional breadth a post-core cut line.
- Added end-to-end evidence checklist, recovery matrix, deployment/install qualification, and explicit owner decisions/MUST-VERIFY list. No source, package, or configuration changes are part of this revision.

---

**How facts are labelled in this plan**
- **VERIFIED-LOCAL / VERIFIED-OFFICIAL** — observed directly in this review on the stated date; version- and source-specific, re-check before implementation.
- **OBSERVED** — indirect evidence, not an official API contract.
- **MUST-VERIFY** — not established; verify in the approved implementation Phase 0 and record evidence in `docs/INTEGRATION_FINDINGS.md`.
Never invent a command, flag, API name or package name. Revision 3.1's register controls; old Revision 2 VERIFIED labels are historical unless specifically reverified above.

---

## 1. What you are building (the owner's requirements)

**DriftCourt** is a terminal tool with a crew of three AI agents that watch a Kubernetes cluster and its Git repository, find differences between them, work out what each difference means, and hand over a report when the shift ends.

1. **Started from the terminal** with the **source to monitor** (Git repo + Kubernetes context + namespaces), the **duration to watch**, and the **medium for the report and voice notes** (Discord, Telegram, Slack, WhatsApp, web push, webhook).
2. **Simple installation on explicitly supported environments:** one documented install command, guided first-run setup and a `doctor` command that explains problems and exact fixes. Do not claim universal OS support before clean-install and recovery testing.
3. **Clear, great and cool:** clear output, a colour and personality per agent, friendly errors, a clean final summary.
4. **Uses its tools perfectly:** each agent can use only the tools it is allowed to use; every tool call is logged; unsafe actions are impossible by design.
5. **Perfect reports:** three separate **voice notes** (one per agent) and one **written report**, in a friendly Gen-Z style. **Every fact comes from recorded data.**
6. **Agents can be renamed** by anyone with one terminal command.
7. **Provider-independent:** the agents are not locked to one AI provider, model, key, login method or Tirion install path. Switching the configured provider must not require touching agent code.
8. **Built with Tirion, run on Omega, gated by SonarQube Cloud.** Tirion also performs the runtime repairs. This is a hackathon requirement and must be real.

**README promise (use exactly):** *Understand drift. Preserve approved hotfixes in Git. Never blindly adopt risky changes.*
DriftCourt is **not** a GitOps reconciler. It never changes the cluster.

**What it does:** (1) observe Git desired state vs. live state and app health; (2) detect meaningful differences, ignoring Kubernetes noise; (3) investigate with evidence; (4) decide one of five verdicts; (5) act on Git only — Tirion edits manifests on an isolated branch, validation runs, a **draft** PR is opened, the real SonarQube result is read; (6) hand over the Dawn Brief to the chosen channels.

---

## 2. Rules for you (Tirion)

1. **Never run `sudo`.** If an operation needs root or a credential, stop at a human checkpoint (Section 3.5) and print the exact command or action.
2. **Check before you install anything** (policy in Section 3). Never overwrite a working tool, never install what the current phase does not need, never install globally when a project-local or user-level install works.
3. **Development-workspace boundary:** while building DriftCourt, edit only the project in the WSL Linux filesystem and explicitly permitted `~/.driftcourt/` private state. Never edit Tirion/Omega settings or credential stores.
4. **Runtime coding-workspace boundary:** runtime Tirion operates only in a dedicated worktree of the explicitly configured monitored repository for a specific KESHAVA-approved task; it must not edit DriftCourt's development workspace or unrelated repositories.
5. **Runtime isolation:** Tirion receives an explicit environment allowlist; no inherited shell environment, Kubernetes credentials, cloud credentials or unrelated secrets. KESHAVA's separate read-only Kubernetes client handles any final live comparison.
6. **No stubs or fake product behavior.** If unfinished, label honestly and omit from product claims.
7. **Never invent product facts.** Counts, links, statuses, actor identities, fixes and receipts come from records; unknown stays `UNKNOWN`.
8. **Read-only cluster:** no resource apply/edit/patch/delete/scale/create; no automatic PR merge. The only permitted POST is the documented Kubernetes access review in Section 7.6.
9. **Secrets never appear** in command-line arguments, logs, reports, audio scripts, prompts, Tirion task files, evidence or Git history.
10. **Verify before assuming.** Check installed help, declarations and official docs before relying on APIs/flags; record evidence in `docs/INTEGRATION_FINDINGS.md`.
11. **Quality bar:** TypeScript `strict`, no `any`, runtime schemas on external inputs, ≥80% new-code coverage, no copy/paste; never suppress Sonar findings or weaken its gate.
12. **Respect phase gates:** previous exit criteria and explicit owner approval are required; Phase 0 is verification only and Phase 1 is first implementation.
13. **Keep it small and excellent.** Use Section 17's cut line; no web dashboard.
14. At each phase end report deliverables, command/test evidence, unfinished work, and mock versus real coverage.

---

## 3. Environment and dependency policy

### 3.1 Three steps, every time
**Step 1 — Check first.** Before installing anything, inspect the real environment: is it installed, which version, does it actually run (`--version` plus a trivial command), is the version compatible, and does the **current phase** need it?
**Step 2 — Classify** it (Section 3.2).
**Step 3 — Install responsibly,** only for classes 2 and 3, only when needed:
- read the official installation instructions first;
- check Ubuntu 24.04 and current-environment compatibility;
- prefer a project-local or user-level install (`node_modules`, `~/.local/bin`);
- say what you are installing and why;
- no `sudo` without a human checkpoint; do not replace an existing working version;
- verify the install afterwards (`--version` and a trivial command) and record it.

### 3.2 Classes
| Class | Who installs | Examples |
|---|---|---|
| **1. Human-managed development prerequisites** | The human, before development | Ubuntu 24.04 (including Ubuntu 24.04 under WSL2), Node.js ≥22.18, npm, Git, Tirion CLI, official Omega CLI for development/hackathon use. pnpm is not used. |
| **2. Project dependencies** | Via npm and lockfile after approval | TypeScript, Vitest, ESLint, Zod, `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`, `@kubernetes/client-node`, YAML parser, and only justified verified dependencies. |
| **3. Additional CLI/runtime tools** | Only after check and official instructions; root actions require human | `gh`, `jq` only if needed, `ffmpeg`, diagnostic-only `kubectl`, verified TTS, optional `kubeconform`. |
| **4. Optional tools** | Only if justified | Docker, Kustomize/Helm, extra TTS providers, later-channel tooling. Do not add Docker/local LLMs by default. |

### 3.3 Package manager decision
Use **npm** with `package-lock.json`; this is the owner's selected package manager. Do not install or require pnpm. Verify each package's actual `engines` metadata from the installed version before declaring compatibility. If an Omega scaffold suggests pnpm, inspect only in a scratch directory and port compatible patterns into the existing npm project.

### 3.4 What each phase needs (check at phase start, not earlier)
| Tool | Class | First needed | Used for |
|---|---|---|---|
| Node ≥ 22.18, npm, git | 1 | Phase 0 | everything |
| Tirion CLI | 1 | Phase 0 | build + runtime repairs |
| Official Omega CLI | 1 | already installed for development/hackathon | help, setup/scaffolding only where verified; never invoke unverified `npx omega` |
| `@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory` | 2 | Phase 1 | app imports, pinned by lockfile |
| `gh` | 3 | Phase 0 (auth check), Phase 3 (PRs) | GitHub |
| SonarQube scanner | 2/CI | Phase 0 | runs in GitHub Actions only |
| `jq` | 3 | only if justified | diagnostics/scripts; prefer Node application logic |
| `kubectl` | 3 (diagnostic) | Phase 2 `doctor` only, if needed | diagnostics only; never product collection hot path |
| `kubeconform` | 4 | Phase 3 (optional) | manifest schema validation (built-in checks otherwise) |
| `ffmpeg` | 3 | Phase 6 | audio conversion to OGG/Opus |
| Piper (or chosen TTS) | 3 | Phase 6 | offline voice notes |
| Discord/Telegram credentials | human | Phase 6 | live channel tests |

### 3.5 Human checkpoints (stop and ask only at these)
- **H1 — Prerequisites.** If `doctor`/the Phase 0 inspection finds a class 1 tool missing or too old, or a class 3 tool that needs `sudo`, print the exact command and stop. The human runs it.
- **H2 — GitHub.** Create a fine-grained token (contents + pull requests on the DriftCourt repo only) and/or run `gh auth login`.
- **H3 — SonarQube Cloud.** Import the repo, create an analysis token, add it as the GitHub Actions secret `SONAR_TOKEN`; create a separate **read-only user token** for runtime use (Section 10.1).
- **H4 — Optional reasoning provider.** No paid reasoning provider is required for the deterministic baseline. Only if the owner enables model-assisted RUDRA, verify the installed Omega provider setup flow and ask the human to configure it directly. Tirion's provider/authentication is separate and configured by the human. Never assume shared credentials or handle passwords/tokens.
- **H5 — Channels (Phase 6).** Create a Discord webhook and a Telegram bot + chat ID.

### 3.6 `docs/PREREQUISITES.md` (you write it in Phase 0, from real findings)
Required, optional and phase-specific dependencies; minimum versions; purpose; where each is checked (`doctor`); install guidance per class; the exact human steps for H1–H5. Update it whenever a dependency is added.

### 3.7 `doctor` and `preflight`
- `driftcourt doctor` inspects the environment, **detects missing or incompatible tools, and prints the exact fix.** It never installs anything. It also writes `docs/INTEGRATION_FINDINGS.md` on request (`--write-findings`).
- `driftcourt preflight` checks everything `start` needs for a specific run (cluster guard, Git access, providers, Tirion, channels, TTS).
- End-user packaging is separate from development dependencies. Choose a single npm-based published-package or versioned-release installation command only after package metadata, `bin`, build, and `npm pack` behavior are verified. Do not make the developer's global Omega CLI an end-user prerequisite. Publish the exact install command only after a clean install succeeds.

---

## 4. Integration architecture (design and build this FIRST)

Four layers, loosely coupled through narrow interfaces. Changing a provider or the Tirion setup must not change agent code.

```text
 Layer A  Omega            workflows, scheduling, handoffs, checkpoints, recovery
 Layer B  Agent framework  identity, roles, instructions, tool permissions, schemas, decisions
 Layer C  Reasoning        ReasoningPort → provider registry → adapters (Omega-configured providers first)
 Layer D  Coding agent     CodingAgentPort → TirionAdapter (replaceable)
```

### 4.1 Layer A — Omega
Omega is the runtime/orchestration foundation for agent execution, workflow coordination, typed handoffs and durable recovery; scheduling must use an actually verified supported mechanism. Agents call only the DriftCourt `src/omega/` adapter, not runtime internals. **VERIFIED-LOCAL declaration evidence:** installed `@future-agi/omega-core` contains `OmegaAgentFlow` in `dist/agent-flow.d.ts` with `run(...)` and `resume(...)`; comments describe a checkpointable workflow and completed agents not being re-run, and explicitly say the flow itself has no independent scheduler/checkpoint format. This is declaration evidence, not proof of runtime crash durability. **MUST-VERIFY:** exact declaration/export path, options, storage/checkpoint wiring, durable semantics across process restart, scheduling, and whether the specific workflow API is public/supported for this use. Do not assert the Revision 2 `AgentWorkflowRunner`, durability option, or supervisor signatures as verified; select only after compiling and exercising the installed package.

### 4.2 Layer B — DriftCourt agent framework (`src/framework/`)
Defines, independently of any provider:
- `AgentDefinition`: stable `id` (`observer` | `investigator` | `steward`), display profile, role, instruction template, persona, **tool allowlist**, input/output schemas, and (for model-using agents) a **reasoning profile reference** — never a provider name.
- Tool registry with typed schemas and per-call logging (Section 6.0).
- Typed handoff messages between agents.
Stable internal IDs and display names are separate (Section 6.5).

### 4.3 Layer C — Reasoning provider integration (`src/providers/`)
**Design goals:** provider-independent, explicit configuration, honest capability reporting, safe failure.

```ts
interface ReasoningPort {
  readonly id: string;                                   // profile id, e.g. "reasoning-default"
  capabilities(): Promise<ProviderCapabilities>;         // discovered at runtime, cached
  check(opts?: { live?: boolean }): Promise<ProviderStatus>;
  generateStructured<T>(req: ReasoningRequest<T>): Promise<ReasoningResult<T>>;
}
type ProviderCapabilities = {
  structuredOutput: "native" | "json-mode" | "text-only";
  toolCalling: boolean; streaming: boolean; local: boolean; maxContext?: number;
};
type ReasoningRequest<T> = {
  agentId: string; purpose: string; system: string; input: unknown;
  schema: ZodType<T>; schemaName: string; timeoutMs: number; maxOutputTokens?: number;
};
type ReasoningResult<T> =
  | { ok: true; value: T; provider: string; model: string; latencyMs: number; usage?: Usage }
  | { ok: false; error: { kind: "unavailable" | "auth" | "rate_limit" | "timeout" | "invalid_output" | "unsupported"; message: string };
      provider: string; model?: string; latencyMs: number };
```
- **Provider registry:** named **profiles** (`providers.profiles.<id>`), each = `{ adapter, route, timeoutMs, retries }`. Agents refer to a profile id (`agents.investigator.reasoning: reasoning-default`). Different agents may use different profiles.
- **Adapters:**
  1. `OmegaProviderAdapter` — preferred provider path only if supported use is verified. Local `omega --help` exposes login/auth-status and setup; exact provider commands/options and supported SDK model routing are **MUST-VERIFY**. The installed SDK index declares `createOmega`, `agent`, `tool`, and `runAgent`, but does not by itself prove credential sharing, route syntax or a compatible reasoning adapter. Validate model output with the schema. Do **not** re-implement vendor HTTP clients unless separately approved and needed.
  2. `ScriptedProvider` and failure/slow variants — tests only.
  3. Others (P2 only if time allows): a direct OpenAI-compatible adapter. Do not build it unless needed.
- **Runtime capability discovery:** use only verified installed CLI/API commands and options. Do not assume provider-check command names or JSON support; persist capability results privately under `~/.driftcourt/`.
- **Structured output:** request JSON, parse, validate with zod; on invalid output allow **one** repair retry; then return `invalid_output`.
- **Timeouts/retries/rate limits:** per-call timeout; exponential backoff for `rate_limit`/`unavailable`; bounded total attempts; typed errors; never loop forever.
- **Credentials:** never in agent prompts, config files, logs or evidence. Config holds only **references** (`omega-managed`, or `env:NAME`). DriftCourt never reads credential stores; it asks the tool's own status command.
- **Safe failure:** if the configured profile is unavailable, return the typed error. **Never silently switch** to another or paid provider. `providers.fallbacks` is an explicit ordered list, empty by default; using one is logged with a visible warning.
- **Support claims:** the registry marks each adapter/provider `live-tested | mock-tested | untested`. Only call a provider "supported" after a real smoke test passed on that provider.
- **Do not assume Omega and Tirion share authentication or provider settings.** They are configured separately and `doctor` reports them separately.

### 4.4 Layer D — Coding-agent integration (`src/coding-agent/`)
```ts
interface CodingAgentPort {
  discover(): Promise<CodingAgentInfo>;                 // executable, version, capabilities
  check(opts?: { live?: boolean }): Promise<CodingAgentStatus>;
  run(task: CodingTask): Promise<CodingTaskResult>;     // create + execute + capture
  status(taskId: string): Promise<TaskStatus>;
  cancel(taskId: string, reason?: string): Promise<void>;
  recover(taskId: string): Promise<CodingTaskResult | "restart" | "unknown">;
  changedFiles(workspace: string): Promise<string[]>;
  diff(workspace: string): Promise<string>;
}
type CodingTask = {
  taskId: string; sessionId: string; workspace: string; promptFile: string;
  allowedPaths: string[]; timeoutMs: number; env?: Record<string,string>;
};
type CodingTaskResult = {
  status: "succeeded" | "incomplete" | "failed" | "denied" | "timeout" | "cancelled" | "unavailable";
  exitCode: number | null; exitClassification?: string; sessionId: string;
  changedFiles: string[]; diffPath: string; outputPath: string; resultFilePath?: string;
  usage?: unknown; startedAt: string; finishedAt: string; adapter: string; adapterVersion: string;
};
```
**KESHAVA only talks to `CodingAgentPort`.** No Tirion command, flag or path appears anywhere else in the code. `TirionAdapter` is the first implementation; a `FakeCodingAgent` is used in tests. Details in Section 9.

### 4.5 Which agents need which layer
- **GARUDA (observer):** deterministic. No model, no coding agent.
- **RUDRA (investigator):** Layer C (`ReasoningPort`) for judgement only; deterministic policy decides what it may answer.
- **KESHAVA (steward):** Layer D (`CodingAgentPort`); may use Layer C only for optional task wording (default: none — task files come from a template).
- **Omega (Layer A)** coordinates all three.

### 4.6 Configuration and secrets (`src/config/`)
- Precedence: shipped defaults < `~/.driftcourt/config.yaml` < `./.driftcourt/config.yaml` < environment variables < CLI flags. One zod schema validates the merged result; errors name the key and the file.
- Config contains **no secrets**. Secret references: `env:NAME`, `omega-managed`, `tirion-managed`, `gh-auth`.
- DriftCourt-owned secrets (GitHub token if not using `gh auth`, `DRIFTCOURT_SONAR_TOKEN`, channel credentials) live in `~/.driftcourt/.env` (mode 600), loaded at start. `init` writes it and checks `.gitignore`.
- A central redaction module masks known secret values and patterns in everything written or sent anywhere. A **canary test** (T16) proves it.

Example:
```yaml
providers:
  profiles:
    reasoning-default: { adapter: omega, route: "<vendor>/<model>", timeoutMs: 60000, retries: 2 }
  fallbacks: []
agents:
  investigator: { reasoning: reasoning-default }
codingAgent:
  adapter: tirion
  tirion: { bin: auto, access: workspace, permissionMode: auto, timeoutSec: 900,
            providerProfile: null, baseModel: null }   # null = use Tirion's own configured provider
```

---

## 5. Terminal experience

### 5.1 Start the agents
```bash
driftcourt start \
  --repo https://github.com/OWNER/REPO --branch main --manifest-path k8s/ \
  --kube-context my-context --namespaces my-namespace \
  --duration 4h --observer-name GARUDA --investigator-name RUDRA --steward-name KESHAVA \
  --notify discord,telegram --voice
```
Missing flags → a wizard asks for the same values and shows a summary. **Once the shift starts it never asks anything again.**
Options: `--repo` · `--branch` (read-only base branch) · `--manifest-path` · `--kube-context` · `--namespaces a,b` · exactly one of `--duration <value>` or `--continuous` · `--observer-name` · `--investigator-name` · `--steward-name` · `--drain-grace 10m` · initial `--notify discord,telegram` · `--voice/--no-voice` · `--tts piper|edge|command` · health/metrics options · optional `--reasoning-profile` · `--tirion-bin` · `--config` · `--data-dir` · `--detach` · `--approval draft-pr|manual`. Default `draft-pr` opens a draft after all checks; `manual` pauses before push/PR. Neither allows base-branch writes or merges.
`--duration` and `--continuous` are mutually exclusive; one is required. `--continuous` ends only on explicit `stop`. Finite duration counts **active execution time**, not time while DriftCourt/process host is stopped. Persist remaining active duration; record UTC downtime separately. Conservatively classify unaccounted intervals between durable updates as downtime and disclose uncertainty. Accept any positive finite value safely representable within documented platform bounds; reject malformed/non-positive/overflowed/unsupported values. Six hours is event evidence only, never a product runtime constraint.

### 5.2 All commands
```text
driftcourt init                       Wizard: config + ~/.driftcourt/.env (chmod 600); checks .gitignore
driftcourt doctor [--write-findings]  Diagnose everything; print exact fixes; never installs
driftcourt preflight [--send-test]    Everything `start` needs; optionally test each channel
driftcourt providers list|check|set   List profiles and status; check [--live]; map agent → profile
driftcourt coding-agent check         Discover Tirion, version, capabilities; [--live] runs a harmless task
driftcourt start [options]            Run a timed shift (foreground or --detach)
driftcourt status --run-id <id>       State, time left, counts, last events (read-only)
driftcourt logs --run-id <id> [-f]    Follow coloured, agent-tagged logs (read-only)
driftcourt resume --run-id <id>       Resume an interrupted run
driftcourt stop --run-id <id>         Graceful stop: drain, checkpoint, finalize
driftcourt report --run-id <id>       Re-render the Dawn Brief from stored data (--open)
driftcourt channels list|test         Adapters and their tested/untested status; test message
driftcourt agents list|rename|set|reset|preview    Names, voices, personas (Section 6.5)
driftcourt verify-evidence --run-id   Hash chain, elapsed time, gaps, counts
driftcourt export-evidence --run-id   Sanitized copy for committing
driftcourt note --run-id <id> "text"  Human-declared note; shown in the report's Disclosure section
```
`providers set investigator reasoning-default` changes which profile an agent uses **without touching agent code**.

### 5.3 Polish
Banner; ✓/✗ preflight checklist; resolved settings; **Run ID** `dc-YYYYMMDD-HHMMSS-xxxx`; scheduled end in UTC and IST; the line `Live cluster: READ-ONLY · Git: draft PRs only · Auto-merge: OFF`. One colour per agent; plain text when not a TTY or `NO_COLOR` is set. Log line: `time  AGENT  kind  message`. Quiet heartbeat line every 10 minutes in the foreground. Final three-line sign-off (one line per agent, from stored facts), report path, delivery results. Human-sentence errors with the fix command; stack traces only with `--verbose`.

### 5.4 Session lifecycle
```text
CREATED → PREFLIGHT → RUNNING → DRAINING → FINALIZING → COMPLETED | PARTIAL
RUNNING → DEGRADED (data gap) → RUNNING
any → INTERRUPTED → RESUMABLE → RUNNING
```
At the finite active-time deadline: `DRAINING` — start no new repair tasks; finish bounded work within `--drain-grace`, otherwise checkpoint `PENDING`/`BLOCKED`. Continuous mode has no deadline and ends only on explicit stop. Unexpected process/host downtime persists `INTERRUPTED`, preserves remaining active duration and records the downtime; resume uses the same Run ID. The machine/WSL must be running for execution. `FINALIZING`: freeze facts → scripts → audio → report → delivery. `COMPLETED` only when complete; otherwise `PARTIAL`. Never wait for a human mid-run; missing permission is BLOCKED.

---

## 6. The agents

All inter-agent messages are schema-validated JSON. Deterministic code does collecting, comparing, policy, storing and reporting. Models are used only for judgement.

### 6.0 Tool registry and permissions
- Each tool: name, typed input/output schema, `kind` (`read` | `git-write` | `external-write` | `local-write`). Every call is logged: agent, tool, argument hash, result status, duration.
- Each agent has a **tool allowlist in code**. A test enumerates the registry and fails if any registered tool mutates the cluster, or if an agent can call a tool outside its list.

| Agent (id) | May use | May not use |
|---|---|---|
| observer | kube read (get/list/watch, service-proxy GET), git read, health/metrics read, normalizer, redactor, evidence store | any model, Tirion, git-write, GitHub, SonarQube, channels, any cluster write |
| investigator | evidence store (read), policy engine, ownership rules, git read (recent commits), `ReasoningPort`, verdict store | Tirion, git-write, GitHub write, any cluster call, any file edit |
| steward | `CodingAgentPort`, git worktree/branch/commit/push, GitHub PR create/update, SonarQube read, manifest validators, kube read (for the final comparison only), evidence store | cluster write, merging, any model provider except via its configured profile, channels |

### 6.1 GARUDA — Observer (`observer`)
1. **Responsibility:** keep a trustworthy, read-only picture of Git intent, live state, application health and workload.
2. **Receives:** session config (repo, branch, manifest path, kube context, namespaces, health/metrics settings, schedule).
3. **Produces:** observations (every result, including `CLEAN` and `UNAVAILABLE`), finding candidates, redacted `EvidenceBundle`s handed to the investigator.
4. **May use / 5. may not use:** see the table above.
6. **Depends on:** `KubeClientPort`, git reader, normalizer, redactor, evidence store, Omega scheduler. No Layer C/D.
7. **Schemas:**
```ts
type EvidenceBundle = {
  findingId: string; version: number; observedAt: string; collectionStatus: "OK" | "PARTIAL";
  resource: { apiVersion: string; kind: string; namespace: string; name: string };
  fieldPath: string; changeClass: "FIELD" | "MISSING_LIVE" | "UNMANAGED_LIVE";
  desiredHash: string; liveHash: string; desiredRedacted?: unknown; liveRedacted?: unknown;
  managedFields: { manager: string; operation: string; time?: string; subresource?: string }[];
  changeReason?: string;                      // from annotation driftcourt.io/change-reason
  git: { commitSha: string; recentCommits: { sha: string; subject: string }[] };
  health: { status: "UP" | "DOWN" | "UNKNOWN"; latencyMs?: number; readyReplicas?: number };
  ownershipMatches: string[]; policyResults: PolicyResult[];
};
```
8. **Workflow:**
   1. Verify repo/branch; record commit SHA; parse manifests under `--manifest-path`.
   2. Compute `clusterId` from the UIDs of the **monitored namespaces** (not `kube-system`, to keep permissions minimal).
   3. Baseline live resources (allowed namespaces and kinds: Deployment, StatefulSet, Service, ConfigMap, Ingress, HorizontalPodAutoscaler).
   4. **Watch** with resource versions; handle bookmarks, `410 Gone` (relist), disconnects (backoff, then full reconcile); record every reconnect/gap.
   5. **Full reconcile every 10 min** (configurable) so a missed event cannot hide drift.
   6. **Normalize and diff** (Section 7.2); compute stable finding IDs (7.4).
   7. **Health probe every 2 min** (`--health`): service proxy by default; `health.mode: url` as an alternative. Record status, latency, readiness.
   8. **Metrics every 5 min** if `--metrics` is set (Prometheus text; configured metric names); plus pod count, restarts, autoscaler current/desired replicas.
   9. Redact secrets; store evidence; **persist every scan result**; hand new/changed findings to the investigator.
9. **Errors/recovery:** cluster or Git unreachable → record `UNAVAILABLE`, back off, keep trying; **never report "no drift" when data could not be collected.** On resume: reconnect watches from a fresh resource version, full reconcile, record the gap.
10. **Recorded as:** `observations.jsonl`, `findings.jsonl`, `application-health.jsonl`, `workload-metrics.jsonl`, plus `events.jsonl` entries.
11. **Tests/exit:** T1, T5 (observer rows), T6; Phase 1 exit criteria.

### 6.2 RUDRA — Investigator (`investigator`)
1. **Responsibility:** decide what a difference means using evidence, within hard policy limits.
2. **Receives:** `EvidenceBundle`.
3. **Produces:** `Verdict` (recorded), and for `ADOPT_CANDIDATE` a handoff `StewardTask` to the steward.
4/5. **Tools:** see table. A model suggestion can **never** override deterministic policy.
6. **Depends on:** policy engine, ownership rules, `ReasoningPort` (profile from config), verdict store.
7. **Schemas:**
```ts
type Verdict = {
  findingId: string;
  verdict: "CONTROLLER_MANAGED" | "ADOPT_CANDIDATE" | "DRIFT_REVIEW" | "UNSAFE" | "NEEDS_HUMAN";
  allowedVerdicts: string[];
  confidence: number;                  // explanatory only, never a permission
  evidenceUsed: string[]; evidenceMissing: string[];
  policyResults: PolicyResult[]; explanation: string; recommendedNextStep: string;
  humanActor: "UNKNOWN" | string;      // managedFields names a manager, not a person
  requiresHumanApproval: boolean;
  reasoning: { profile: string; provider?: string; model?: string; status: "ok" | "unavailable" | "invalid_output" | "skipped" };
};
type StewardTask = { taskId: string; findingId: string; verdictRef: string; resource: ResourceRef;
  fieldPath: string; targetValue: unknown; previousValue: unknown; allowedFiles: string[];
  evidenceRefs: string[]; idempotencyKey: string; createdAt: string };
```
8. **Workflow:**
   1. Receive evidence; skip if the same `findingId`+`version` already has a verdict.
   2. **Ownership check** (field-level rules, Section 7.3).
   3. **Provenance check:** managedFields manager/time, audit actor if audit data exists, change-reason annotation, recent Git commits. Unknown stays `UNKNOWN`.
   4. **Deterministic policy** (7.5) → violations produce `UNSAFE`.
   5. `preclassify` builds the **allowed verdict set**: policy violation → only `UNSAFE`; matched ownership rule → `CONTROLLER_MANAGED` allowed; no provenance → only `NEEDS_HUMAN`/`DRIFT_REVIEW`; `ADOPT_CANDIDATE` only if the field class is adoptable by policy **and** intent evidence exists (change-reason annotation or an adoption rule).
   6. If exactly one verdict is allowed, **do not call a model**; record it. Otherwise call `ReasoningPort.generateStructured` with the redacted evidence and the allowed set.
   7. **Validate** the model output: schema valid, verdict ∈ allowed set, evidence references exist. Anything else → `NEEDS_HUMAN` ("reasoning unavailable" / "invalid output").
   8. Record the verdict (with provider/model names only — no secrets).
   9. Hand `ADOPT_CANDIDATE` findings to the steward. Everything else stays in the report.
   10. **Trend assessment every 30 min:** health, restarts, replica movement, drift counts; escalate only when a configured threshold is crossed; otherwise record "no change" with the numbers.
9. **Errors/recovery:** provider `unavailable`/`auth`/`rate_limit`/`timeout` → typed error recorded, bounded retries, then `NEEDS_HUMAN`; **no silent provider switch**. Interrupted step → idempotent (verdict keyed by `findingId`+`version`).
10. **Recorded as:** `verdicts.jsonl` and `events.jsonl`.
11. **Tests/exit:** T2, T3, T12, T13; Phase 2 exit criteria.

### 6.3 KESHAVA — Steward (`steward`)
1. **Responsibility:** turn an approved `StewardTask` into a verified Git proposal. Never mutates the cluster. Never merges.
2. **Receives:** `StewardTask` (only for `ADOPT_CANDIDATE`, no `UNSAFE` result).
3. **Produces:** a branch, a draft PR, validation results, the real SonarQube result, and a final task status.
4/5. **Tools:** see table.
6. **Depends on:** `CodingAgentPort`, git, GitHub, SonarQube client, validators, idempotency ledger.
7. **Schemas:** `StewardTask` (above); `StewardOutcome = { taskId, status: "READY_FOR_REVIEW" | "DRAFT_PENDING" | "FAILED" | "BLOCKED" | "NEEDS_HUMAN", branch, prUrl?, files[], validation, sonar: { status: "PASSED" | "FAILED" | "NOT_COMPUTED", link? }, attempts, reason? }`.
8. **Workflow:**
   1. **Check task:** stable finding ID, verdict `ADOPT_CANDIDATE`, evidence refs exist, allowed files exist, no `UNSAFE` policy result; take a per-finding lock; if a branch/PR already exists, resume it.
   2. **Isolated worktree** on branch `driftcourt/<findingId-short>` from the configured branch tip.
   3. **Prepare the scoped task** from the template (Section 9.4): exact resource, field path, target value, allowed file(s), redacted evidence summary. Persist `taskId`, `sessionId`, prompt hash **before** calling the coding agent.
   4. **Call `CodingAgentPort.run`.**
   5. **Inspect the result yourself:** `changedFiles`, `diff`. **Reject** if any file outside `allowedFiles` or `--manifest-path/**` changed, if more than the target resource changed, or if nothing changed. The model has no authority here.
   6. **Validate:** YAML parses; schema check (kubeconform if installed, otherwise built-in structural checks); re-run the **policy engine** on the new manifest (must add no violation); run repo tests if configured; do a **fresh normalized comparison of the new manifest vs. live** using the read-only identity, proving the adopted field now matches.
   7. **Commit** (trailer `DriftCourt-Task: <taskId>`) and **push** only the permitted changes; **create or update a draft PR** (idempotency key `pr:<findingId>`). PR body: evidence summary, verdict, validation results, "No cluster changes were made", rollback note, agent display name.
   8. **Read the real SonarQube PR analysis and quality gate** (Section 10) with a bounded wait.
   9. **Failures/retries:** on validation or Sonar failure, send the **actual** findings back to the coding agent for at most **2** repair attempts, each fully re-validated. Still failing, or `NOT_COMPUTED` → the PR stays draft, outcome `NEEDS_HUMAN` with the reason.
   10. Record the final outcome. Never mark ready unless tests, policy re-check, comparison and the Sonar gate **all** passed.
9. **Errors/recovery:** coding agent `timeout`/`unavailable`/`denied`/`incomplete` → recorded, bounded retry, then `BLOCKED`. After a crash, follow Section 8.4 (inspect the worktree, the ledger, the remote branch/PR before retrying).
10. **Recorded as:** `task-history.jsonl`, `sonar-results.jsonl`, `events.jsonl`, the task file and Tirion output under `runs/<id>/tasks/`.
11. **Tests/exit:** T4, T5, T14, T15, T18; Phase 3 exit criteria.

### 6.4 The Reporter is not an agent
Reporting is deterministic code (Section 12). Three agents only.

### 6.5 Agent identity and renaming (from the terminal)
- **Stable IDs:** `observer`, `investigator`, `steward` — used by code, paths, Omega agent IDs, checkpoints and database rows. Renaming never touches them.
- `config/agents.default.yaml` (shipped, never edited by commands):
```yaml
agents:
  observer:     { name: GARUDA,  role: Observer,     color: cyan,  persona: calm,    voice: auto-1 }
  investigator: { name: RUDRA,   role: Investigator, color: amber, persona: blunt,   voice: auto-2 }
  steward:      { name: KESHAVA, role: Steward,      color: green, persona: relaxed, voice: auto-3 }
```
- User overrides go to `~/.driftcourt/agents.yaml`, written by:
```bash
driftcourt agents list
driftcourt agents rename garuda ASTRA              # by current name or id, case-insensitive
driftcourt agents rename investigator "Judge Dredd"
driftcourt agents set ASTRA --voice voice-id --persona calm|blunt|relaxed|custom:"text" --color magenta
driftcourt agents reset ASTRA                      # or: reset --all
driftcourt agents preview ASTRA                    # sample intro line (+ 1-second audio sample when TTS works)
```
- Names: 2–24 characters (letters, digits, spaces, hyphens), unique among the three (case-insensitive); invalid names are rejected clearly.
- The new name appears wherever people read it: log tags and colours, voice notes ("ASTRA here…"), report headings, PR signature, commit author (`ASTRA (DriftCourt)`), HTML player labels. Personas change tone only — never facts, verdicts or validation.
- A run records its names in `run.json`; `resume` and `report` reuse them (`report --use-current-names` re-renders with new ones). Renaming during a run does not affect that run; the CLI warns.
- Provider/Tirion configuration is **not** part of the agent profile, so renaming or re-voicing never affects integrations.

---

## 7. Kubernetes engine

### 7.1 Collection and testability
Use `@kubernetes/client-node` (**MUST-VERIFY** current API). Put it behind `KubeClientPort` (list, watch, get, service-proxy GET, access reviews) so everything can be tested with a fake. Read with the **reader identity**. `kubectl` is allowed only in `doctor` diagnostics.

### 7.2 Normalization and comparison (never compare raw YAML text)
- Match by `(apiVersion, kind, namespace, name)`.
- **Subset comparison:** for each field in desired, compare with live. For live-only fields flag only: container `env`, `args`, `command`, `volumes`, `volumeMounts`, `ports`, added containers, user labels/annotations, and `replicas` when no autoscaler owns it. **Never flag server-defaulted scalars** (e.g. `progressDeadlineSeconds`, `revisionHistoryLimit`, `terminationGracePeriodSeconds`, `dnsPolicy`, `restartPolicy`, `schedulerName`, `imagePullPolicy` defaults, `protocol: TCP`, Service `clusterIP`/`clusterIPs`/`ipFamilies`/`internalTrafficPolicy`/`sessionAffinity` defaults).
- Strip `status`, `metadata.{uid,resourceVersion,generation,creationTimestamp,managedFields,selfLink,ownerReferences}`, `kubectl.kubernetes.io/last-applied-configuration`, `deployment.kubernetes.io/revision` and other system annotations.
- Canonicalize quantities and types (`500m` = `0.5`, `1Gi` = `1024Mi`, ints vs strings).
- A missing live resource and an extra live resource are findings too (`MISSING_LIVE`, `UNMANAGED_LIVE`), limited to allowed kinds and namespaces.
- Plain YAML in v1. A `kustomization.yaml` is an `UNSUPPORTED_RENDERING` preflight warning.

### 7.3 Ownership (never a human identity)
- `managedFields` gives manager, operation, time, subresource — **not** which human acted. Report `humanActor: UNKNOWN` unless a Kubernetes audit event is available.
- Rules are **field-level** in `config/ownership.yaml` (field path + expected manager + conditions), e.g. `spec.replicas` on a Deployment targeted by an autoscaler, changed through the `scale` subresource. **Do not hard-code manager strings from memory.** Ship the file with clearly marked placeholders and `docs/OWNERSHIP.md` explaining how to confirm the real manager string (`kubectl get <resource> -o yaml --show-managed-fields`). Preflight warns while a rule is still a placeholder.
- Never treat a whole resource as controller-managed because one field is.

### 7.4 Stable finding identity
`findingId = sha256(clusterId | kind | namespace | name | fieldPath | desiredValueHash | liveValueHash)` (hashes, not raw values). Same difference → update `lastSeenAt`/occurrences, no new work. Changed live value → new `version` linked to the previous. `clusterId = sha256(sorted UIDs of the monitored namespaces)`.

### 7.5 Deterministic safety policy (`config/default-policy.yaml`, user-editable)
Defaults: privileged containers; missing non-root policy where required; `hostPath`/`hostNetwork`/`hostPID` unless allowed; extra Linux capabilities outside the allowlist; new `NodePort`/`LoadBalancer` exposure; plaintext secret-looking values in env/ConfigMap; `:latest` or untagged images; removed resource limits or probes. Exceptions need `reason`, `scope`, `owner`. These are defaults, not universal truths — say so in the docs. Secret values are never printed, sent to a model, stored in plain text, or put in audio.

### 7.6 Cluster safety guard and the read-only identity
Every cluster operation DriftCourt performs must be justified; the full list is:
| Operation | Why it is necessary |
|---|---|
| `get/list/watch` on Deployment, StatefulSet, Service, ConfigMap, Ingress, HPA (monitored namespaces) | observation |
| `get` on `namespaces` limited by `resourceNames` to the monitored namespaces | cluster ID |
| `get` on `services/proxy` for the health/metrics service | health and metrics without port-forward (alternative: `health.mode: url`) |
| `list/get` pods (optional) | pod count, restarts |
| `list` events (optional) | extra evidence |
| `SelfSubjectRulesReview` / `SelfSubjectAccessReview` (POST, creates no cluster object) | preflight proof of permissions |
Nothing else. Secrets and RBAC objects are never read.
- **Preflight proof:** run `SelfSubjectRulesReview` per monitored namespace and compare to the list above; run `SelfSubjectAccessReview` for create/update/patch/delete on the allowed kinds and require `denied`. Fail with the fix if the identity can write. The "no mutating call" test explicitly allowlists the two access-review calls and nothing else.
- Also: context exists; API server is loopback/private **or** `--allow-remote-cluster`; cluster ID matches the saved one on resume; namespaces exist; refuse contexts matching `prod|production` unless `--i-know-this-is-production`.
- Ship `docs/READ_ONLY_ROLE.md` with a generic Role/RoleBinding/ClusterRole example (placeholders) the user adapts.

---

## 8. Omega durability, idempotency and recovery

### 8.1 Setup facts
- **VERIFIED-LOCAL:** project dependency ranges, lockfile and installed top-level `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` resolve to 1.8.3; global official Omega CLI is 1.8.3. Node is v22.24.0. Do not infer transitive versions/engines without metadata.
- **MUST-VERIFY:** command/API list and claims about `omega setup`, `omega provider`, `omega doctor`, Echo, `omega init`, subagent supervision and any `@omega/*` package warning against version-matched official docs and package metadata before use. The locally observed `omega --help` includes setup/login/auth status/init/run/validate/subagent commands; that does not prove all flags or semantics listed in Revision 2.
- Pin/review through committed lockfile and use project-local CLI only if the installed package exposes it; global CLI status does not establish project dependency parity. Never install or depend on a package not verified to be the official `@future-agi` distribution.

### 8.2 Using `omega init` without breaking the project
1. Run `npx omega init --help` first (already shown to be the real syntax).
2. **Never run `omega init` in the repo root or any non-empty folder, and never with `--force` there** (it replaces existing files and writes a project of its own — a nested project).
3. Generate a scaffold in a **scratch folder outside the repo** (e.g. `$(mktemp -d)`) with `--model echo`, study its agent spec, workflow and eval files, then port only the patterns you need into `src/omega/`. Delete the scratch folder afterwards. Record what you learned in `docs/INTEGRATION_FINDINGS.md`.

### 8.3 Orchestration — Revision 3 binding requirements
- Workflow sequence: preflight/config snapshot → scheduled observation/reconciliation by GARUDA → typed evidence handoff → RUDRA deterministic policy/provenance and only-needed reasoning → typed approved-candidate handoff → KESHAVA isolated coding/validation/PR/Sonar follow-up → reporting/delivery. No workflow is complete merely because three scripts ran; capture Omega execution records and handoff inputs/outputs with stable correlation IDs.
- Compare and select version-compatible documented Omega primitives: workflow checkpoints/run store as the primary candidate; durable runs only if needed for agent-level execution; runtime tool journal for eligible repeatable calls; journaled task epochs only for justified multi-step effects with suitable compensation; work queue only for independently leased/concurrent jobs; governed process/runtime harness only as optional supervision/audit. They are distinct, not interchangeable. Current public docs say a governed runtime alone does not resume a killed agent process.
- Use the actual installed Omega runtime/library, not independent agent loops wrapped in Omega terminology. Each custom agent has stable identity, constrained tools and typed input/output/handoffs. No generic crew replaces them. The workflow state must use a genuine persistence store/checkpointer connected according to verified APIs; an in-memory checkpoint is not a disk guarantee. Document exact exports/storage/restore behavior and real process-kill evidence.
- **MUST-VERIFY before implementation:** installed 1.8.3 exports/signatures for selected workflow/agent/handoff/scheduler/persistence APIs; persistence backend and crash semantics; completed vs in-flight recovery; process restart; retention/version compatibility; invocation observability; long-running workers. Official durability documentation describes distinct primitives but does not prove compatibility with local 1.8.3. Do not assume any previously named API, option, Echo route or supervisor shape without local evidence.
- Select the smallest supported Omega durable-workflow surface that can prove checkpoint, restart, resumption, scheduling and typed agent handoffs. Save exact imports, signatures, configuration, test output and known limits in findings. If no supported durable mechanism meets recovery criteria, stop for an owner/architecture decision rather than substituting JSON checkpoint files and claiming Omega recovery.
- Use an Omega no-key/Echo route only if current local docs confirm it; label it plumbing-only, never real reasoning. The full live reasoning provider remains optional to deterministic operation and separately configured; no implicit shared Tirion credentials.
- Scheduling uses persisted run schedule and active-execution accounting. Finite duration consumes time only while DriftCourt is active and making progress; stopped process/host time is downtime. Persist remaining duration at bounded intervals; classify time unaccounted at crash conservatively as downtime and disclose uncertainty. Continuous mode ends only on explicit stop. No fixed runtime/minimum/six-hour cap; only documented safe representation/platform bounds.
- Resume restores same Run ID and snapshotted names/config/provider/schedule/permissions. Reconcile in-flight work against the real world. The computer/WSL must be running for execution; durable recovery does not imply work while powered off.
- Omega's workflow/run store owns workflow identity/checkpoint state; supported runtime journals protect eligible repeated tool calls; the application ledger/outbox tracks external-effect intent/reconciliation. Both Omega persistence and app reconciliation are required.

### 8.3.1 Real collaboration contract
- GARUDA emits versioned `EvidenceBundle` with run/finding/version IDs, observation timestamp, collection completeness and evidence references; RUDRA acknowledges/records exactly that version before issuing a verdict.
- RUDRA emits versioned `Verdict`; only deterministic policy-admissible `ADOPT_CANDIDATE` creates a `StewardTask` with task ID, evidence refs, exact allowlisted files, input hashes and idempotency key. KESHAVA verifies referenced verdict/evidence and records acceptance/rejection.
- Handoffs are durable, schema-validated, replay-safe and correlated to Omega run/step IDs. A duplicate handoff must return the existing outcome, not create another task. Test traces must show all three custom identities executing and the actual payload chain, not just log labels.
- `init` offers first-run selection of all names, defaulting to GARUDA/RUDRA/KESHAVA; `start` accepts explicit `--observer-name`, `--investigator-name`, `--steward-name`; later rename commands remain supported. IDs never change, values are validated, and run snapshots restore on resume.


### 8.4 Making recovery and idempotency technically achievable
A checkpoint is **not** exactly-once. Therefore:
- **Outbox ledger** (`storage/ledger.ts`, SQLite): before every external effect (branch, push, PR, coding task, audio file, channel send) write an **intent** row `(idempotencyKey, type, params hash, state=INTENDED)`; after the effect, mark `DONE` with the external ID. On resume, for every `INTENDED` row, **inspect the real world** (does the branch/PR/file/message exist?) before retrying.
- **Git idempotency:** commit trailer `DriftCourt-Task: <taskId>`; before committing, check branch history; before PR creation, find an existing PR for that head. KESHAVA writes/pushes only its task-specific feature branch; configured base branch is never a write target and merging is outside DriftCourt.
- **Coding-task recovery:** `taskId`, `sessionId` and prompt hash are persisted **before** the call. After a crash: (1) if a valid result file exists, reuse it; (2) else if the adapter reports session resume support (`--session-id` + `--resume-existing`, **OBSERVED**, confirm via `tirion help`), resume that session; (3) else reset the isolated worktree to the branch tip and run the task again. All validation re-runs either way.
- **Workflow resume:** restore Omega state, reconnect watches and full-reconcile, record downtime, skip completed steps and re-check in-flight steps. Unknown remote effect outcome is `UNKNOWN`/`NEEDS_HUMAN`; never claim exactly-once or retry blindly without remote proof. Print recovered checkpoint and completed-step count.
- An optional systemd user unit may be offered only on qualified Ubuntu/WSL configurations. It is not a dependency or guarantee. CLI foreground/manual startup and explicit resume must work without it; it cannot keep WSL/host alive while powered off.

---

## 9. Tirion integration (`TirionAdapter`)

Tirion is a bounded code-editing worker, not the supervisor. KESHAVA never sees a Tirion flag.

### 9.1 Discovery
- Executable: `codingAgent.tirion.bin` (`auto` = `TIRION_BIN` env, then `PATH`, then `~/.local/bin/tirion`) or `--tirion-bin`. Resolve a path to absolute once.
- `tirion --version` and `tirion help` (offline reference; **VERIFIED by Tirion's README:** `tirion help <topic>` opens a topic). Parse `tirion --help` output into a **capability matrix** and record it in `~/.driftcourt/capabilities.json`.
- **Never invent arguments.** Build the command line only from flags the installed help output shows.
- Compatibility: a supported-version range lives in config; outside it → `doctor` warns and the adapter runs in "unknown version" mode with extra validation.

### 9.2 Flags to look for (OBSERVED in public hackathon projects — confirm each with the installed Tirion)
`--prompt <text|@file>` (task via file or stdin) · `-C`/`--cd <dir>` · `--mode build` · `--access workspace` · `--prompt-permission-mode <mode>` (values seen: `fail-on-ask`, `allow-and-record`, `auto-approve-ask`) · `--format result-json` with `--result-file <file>` · `--output-last-message <file>` · `--timeout <seconds>` · `--session-id <id>` with `--resume-existing` · `--shell-sandbox required` · `--no-subagents` · `--no-memory-auto-save` · `--max-output-tokens <n>` · `--build-provider-profile`/`--build-base-model` (with env equivalents such as `TIRION_BUILD_PROVIDER_PROFILE`) · `--deny-tool` · network is off unless an allow flag is given (never pass it).
**OBSERVED result file fields:** `outcome.status`, `exit_classification` with values `success`, `incomplete`, `failure`, `permission_fail`, `budget_cap`, `connection_lost`, `cancelled`, plus cost/usage and a summary. Validate the file with a tolerant schema; if it is missing or malformed, treat the task as failed and keep the raw output.

### 9.3 Provider handling
- Tirion manages its own provider, model and authentication. **MUST-VERIFY** supported provider/profile selection and headless status methods; never assume Omega shares them.
- Default: **do not** pass provider flags; Tirion uses what the human configured (H4). Optional `providerProfile`/`baseModel` config is passed **only** if the capability matrix shows the flags exist. Log profile/model **names** only.
- Never put credentials in task files, env passed to Tirion by DriftCourt, or logs.
- **Privacy:** Tirion can upload session traces and telemetry according to its own settings (**VERIFIED in Tirion's README:** traces are off until the user approves; telemetry is on by default). Task files contain redacted evidence; `doctor` warns if trace uploads are enabled. DriftCourt never changes those settings.
- Omega and Tirion authentication are separate. `doctor` and the live smoke tests check each independently.

### 9.4 Execution
- Keep interactive development sessions separate from runtime headless tasks. Invoke through a supported Omega worker/supervisor only after local declaration and crash semantics are verified. Headless availability alone proves no supervision/cancellation/resume behavior. Task text uses protected file/stdin, never shell arguments.
- Runtime workspace: dedicated Git worktree of the explicitly configured monitored repository, task-specific feature branch; base branch read-only. Pass explicit environment allowlist, never inherited shell state, KUBECONFIG, Kubernetes/cloud credentials or unrelated secrets. KESHAVA's separate read-only client performs final live comparison.
- **Permission handling:** capability matrix and harmless edit probe in temporary worktree. Test actual semantics; do not assume fail-on-ask, allow-and-record and auto-approve-ask are equivalent. Select least-privilege mode allowing only intended edits and stopping/denying network, out-of-workspace, privileged and unrelated actions. Never use broad bypass. If no safe unattended mode is proven, tasks remain BLOCKED/NEEDS_HUMAN rather than weakening safeguards.
- Prefer a required shell sandbox when installed Tirion and WSL2 support it. If unavailable, document the limitation and strengthen OS/process/worktree controls; do not silently fall back to broad access.
- Per-task hard timeout (default 15 min) with process-group kill; at most 2 retries; the adapter returns `timeout`, never hangs.
- Capture: task ID, session ID, exit code, classification, stdout/stderr (redacted), result file, changed files (`git status --porcelain`), diff (`git diff`), duration, usage.

**Private task file template** (`~/.driftcourt/runs/<id>/tasks/<taskId>.md`):
```text
# Task <taskId> — preserve a live Kubernetes change in Git
Finding: <findingId>   Resource: <kind>/<name> in <namespace>
Change: set <fieldPath> to <value> (live value; desired in Git was <old value>)
Evidence summary: <redacted, 5-10 lines>
You may edit ONLY: <exact file path(s)>
Rules: minimal change, preserve comments/formatting/order, no unrelated edits,
no new resources, no secrets, do not touch any other file, do not run cluster commands.
Done when: the file parses as YAML and only the line(s) above changed.
```
File-scoping and validation are **never** delegated to the model.

---

## 10. SonarQube Cloud (a real gate)

### 10.1 Plans, tokens and where each secret lives
- **MUST-VERIFY:** current SonarQube Cloud plan/pricing, public-repository eligibility, branch/PR analysis limits and target-branch rules for the actual account/project. Official docs fetched in this review establish CI/PR analysis and quality gates generally, but not the account's plan. Do not rely on Revision 2's late-2026 pricing/plan statement or assume this repository qualifies without checking account UI and a real analysis.
- **Two separate tokens:**
  1. GitHub Actions secret `SONAR_TOKEN` — used by the scanner in CI only. Set by the human (H3).
  2. Local runtime token `DRIFTCOURT_SONAR_TOKEN` — a **read-only user token** in `~/.driftcourt/.env`, used by KESHAVA to read PR results. Never reuse the CI token.
- Never print either token; redact both.

### 10.2 CI and the gate
- `.github/workflows/ci.yml`: install with the lockfile, lint, type-check, run tests with coverage (lcov), then the Sonar scan, on push and on pull requests. `sonar-project.properties` points at `src/` and the lcov file.
- The `main` quality gate must pass. **Never weaken or replace the gate.**

### 10.3 Runtime reading (KESHAVA)
Use the SonarQube Cloud web API with `DRIFTCOURT_SONAR_TOKEN`: find the analysis for the PR and read `api/qualitygates/project_status` (with the `pullRequest` parameter) and the PR's open issues (**MUST-VERIFY** exact parameters by calling the API in the live smoke test). Mapping: `OK` → `PASSED`; `ERROR` → `FAILED`; none/not yet available/not covered by the plan (for example a PR not targeting `main` on the Free plan) → `NOT_COMPUTED`. **`NOT_COMPUTED` and `FAILED` are never reported as passed.** Bounded wait (default 15 min). Do not depend on Tirion's `/config vortex` link; if the human has set it up, treat it as a bonus, not a requirement.
The monitored repository may be a different repository from DriftCourt's own; if it is not connected to SonarQube, the outcome is `NOT_COMPUTED`, stated honestly in the report.

### 10.4 Scope honesty
SonarQube checks the code/config it supports. Kubernetes-specific safety rules stay in DriftCourt's own policy engine.

---

## 11. Evidence and logs

Private state under `~/.driftcourt/` stores Omega run/checkpoint data, SQLite ledger/outbox, raw Tirion output, task prompts and private recovery metadata. Repository-visible `runs/<RUN_ID>/` contains only sanitized timestamped logs and approved redacted summaries/reports/audio; `evidence/` contains explicitly exported sanitized bundles. Document privacy classification/retention in `docs/PRIVACY_AND_RETENTION.md`; never copy private state wholesale into the repository.
- Append-only JSONL; every record has `seq`, `ts` (UTC ISO-8601), `runId`, `agent` (internal id), `kind`, `data`, `prevHash`, `hash`. The hash chain detects accidental edits; **do not claim it is third-party proof**.
- **Heartbeat every 60 s** (memory, event-loop lag, watch status, last successful collection). Keep memory bounded.
- **Gap detector:** a wall-clock jump of more than 90 s between heartbeats (laptop sleep, WSL pause) → `HOST_SUSPEND_SUSPECTED`, run marked `DEGRADED`, shown in the report. Elapsed time is computed from real start/end timestamps.
- `verify-evidence` re-computes the chain and elapsed time, counts heartbeats/reconciles/health checks, lists gaps; the Dawn Brief embeds the result.
- `driftcourt note` writes to `notes.jsonl`, shown in the report's **Disclosure** section.
- `export-evidence` writes only an allowlisted sanitized copy (no tokens, kubeconfigs, webhook URLs, Secret values, private paths, raw Tirion traces/prompts or checkpoints) for optional publication under `evidence/`. Private state is never committed.

---

## 12. The Dawn Brief

### 12.1 Pipeline (everything is data-bound)
```text
stored records → facts.json (aggregation code, no model)
              → 3 agent scripts + 1 written report (template, optional model polish)
              → validator: every number, ID, link and status in the text must exist in facts.json
              → TTS: 3 separate audio files, distinct voices
              → HTML page with 3 audio players + the report
              → delivery through the selected adapters
```
- `facts.json` holds: repo/branch/commits, cluster ID, namespaces, start/end/elapsed, counts (health checks, reconciles, watch events, reconnects), health/workload summary, autoscaler replica movement, findings with verdicts, coding tasks, PR URLs, Sonar result and link, pending/blocked items, gaps, deliveries, notes, the `verify-evidence` result, the **agent names used**, and the provider/coding-agent **names and versions** used.
- **Validator (required):** after any model polish, extract all digits, IDs, URLs and status words and check each exists in `facts.json` (or is a harmless word). On failure, fall back to the plain template and log `BRIEF_VALIDATION_FALLBACK`. If the reasoning provider is unavailable, use the template (no polish) — never block the report.
- If an agent did nothing, its script says what it checked and why no action was justified.
- Never fabricate delivery receipts: a receipt exists only if the adapter returned a real result.

### 12.2 Three voice notes (55–85 words, about 20–35 s each)
- **Observer — "What I saw":** repo, cluster, how long, real check counts, app health, drift seen or "no unexplained drift".
- **Investigator — "What it means":** strongest verdicts and why, controller noise suppressed, unsafe/unclear items, decisions needed, confidence limits.
- **Steward — "What I changed":** actual edits, files, PR link, validation, real Sonar status, pending work. Always: "Nothing merged, cluster untouched."
- Each opens with its current display name. Personas: calm, blunt, relaxed (changeable, 6.5).

### 12.3 Gen-Z tone guide (clear beats clever)
- A sharp teammate doing a morning handover: short sentences, warm, lightly witty. **Max two slang words per note** (e.g. "lowkey", "no cap", "locked in", "ngl"), never inside numbers, IDs or statuses. No memes, no emojis in audio.
- One-line hook to open, one-line sign-off to close. Facts exact; jokes optional.
- **No jokes when something failed, is unsafe or unknown.** Say it plainly.
- Illustrative style only (never reuse as facts): *"Morning. I kept eyes on the cluster all night and it stayed healthy, no cap."* · *"One change was just the autoscaler doing its job, so I let it slide. One needs a human."* · *"PR's up as a draft, Sonar gate is green, nothing merged, cluster untouched."*
- The written report keeps the same voice but stays scannable.

### 12.4 Written report (`dawn-brief.md` + self-contained `dawn-brief.html` with three audio players)
```text
# DriftCourt — The Dawn Brief
Repo · branch · commit | Shift start → end (UTC + IST) · elapsed | Cluster · namespaces | Run ID
Overall: HEALTHY | ATTENTION NEEDED | PARTIAL
## The quick read        (3 bullets, Gen-Z voice, facts from facts.json)
## What the crew saw     (checks done, health, traffic, replica movement, gaps)
## Decisions             (finding → evidence → verdict → why)
## Git work              (tasks, files, PR links, tests, SonarQube gate)
## Needs your attention  ("None" only if the data confirms none)
## Next move             (one clear action)
## Disclosure            (anything synthetic, human notes, integrations used, unavailable services)
## Evidence & delivery   (verify-evidence result, receipts, how to re-run `driftcourt report`)
```

### 12.5 TTS (`tts/provider.ts`)
- Must work **offline, free, installable by script**. First choice: an offline neural TTS such as **Piper** with three different English voices (**MUST-VERIFY** the current install method and licence; record it). Optional: `edge` (online, unofficial, off by default), `command` (any CLI the user supplies), API providers via env key.
- Output OGG/Opus via `ffmpeg`. Cache by `sha256(runId|agentId|scriptText|voiceProfile)` so resume never regenerates. No cloned real-person voices.
- TTS failure → the text report is still delivered; audio marked failed/pending in receipts. `doctor` synthesizes a 1-second sample and validates the OGG.

---

## 13. Notification adapters (plug-in; add a channel without touching core)

```ts
export interface NotificationAdapter {
  id: string;
  status: "live-tested" | "mock-tested" | "untested";
  capabilities: { text: boolean; audioUpload: boolean; nativeVoiceNote: boolean;
                  richFormatting: boolean; maxFileBytes?: number };
  validate(config: unknown): Promise<ValidationResult>;
  send(brief: DawnBrief, config: unknown, ctx: { idempotencyKey: string }): Promise<DeliveryReceipt>;
}
```
- A registry auto-discovers adapters from `src/notifications/adapters/*` and from `~/.driftcourt/adapters/` (drop-in file or `driftcourt-adapter-*` npm package). `docs/ADD_A_CHANNEL.md` has a 30-line example. Report generation has no platform branches.
- **Initial implementation:** Discord and Telegram only, live-test both. Keep common adapter interfaces for Slack, WhatsApp, Web Push and custom webhook but defer until core recovery, install and initial channels pass. These are later work, not first-release blockers. Report actual tested/untested status; never claim untested channels work.
- **Discord:** webhook, multipart upload (three audio files + text/embed). **Telegram:** three `sendVoice` (OGG/Opus), then the report (split if long) with links. **Slack:** bot token + the current external file-upload flow. **WhatsApp:** official Business Platform only; respect opt-in and the 24-hour window, fall back to a template-style message with a report link; state the limit in docs; do not promise voice delivery in every case. **Web Push:** minimal service worker + VAPID keys; opens the HTML report; no audio in the push. **Webhook:** HMAC-signed JSON.
- A channel that cannot send audio gets text + the HTML link. **Never silently drop the voice notes.**
- Every send has an idempotency key, exponential backoff, stored receipts (message IDs, status, errors). One channel failing never blocks the others or the saved report. Credentials only from env / `~/.driftcourt/.env`; `channels test` sends a clearly marked test message.

---

## 14. Robustness

- **Network:** every outbound call (GitHub, SonarQube, providers, channels) has a timeout, backoff and a recorded outcome. An outage or rate limit degrades one function, never the session.
- **Model budget:** per-call timeout, retries with backoff, per-hour call/token budgets. Provider unavailable → investigator `NEEDS_HUMAN`; steward uses its coding agent only. Never loop forever; never switch providers silently.
- **Timers:** monotonic clock while active plus UTC timestamps for audit/downtime. Persist active-time accounting frequently; resume with remaining duration and disclose unaccounted intervals.
- **Resources:** bounded buffers, streaming writes, graceful shutdown on SIGINT/SIGTERM (checkpoint, then exit).
- **Doctor checks:** supported OS/runtime, systemd availability as informational, resource constraints, tool versions and credential presence without values, provider/Tirion status, TTS and configured channels. Do not claim systemd keeps WSL running or work happens while host is off.

---

## 15. Tests

Goal: prove the agents behave correctly and use their tools correctly, with **fakes**, so the default suite runs anywhere in minutes. **Mock proof is never presented as real-world proof.**

### 15.1 Fakes (`tests/fakes/`)
`FakeKube` (implements `KubeClientPort`, hand-written fixtures: clean object, each noise class, real changes, an unsafe change, an autoscaler-driven change) · `FakeCodingAgent` and `fake-tirion` executable (modes: edits allowed file · edits forbidden file · no change · hangs · exits non-zero · writes malformed result file · crashes mid-run) · fake SonarQube and GitHub HTTP servers · `ScriptedProvider` (+ slow, failing, unauthenticated, rate-limited, invalid-output variants) · fake TTS command · mock channel servers.

### 15.2 Proof tests (default suite)
| # | Test | Proves |
|---|---|---|
| T1 | Normalize/diff on fixtures | identical = `CLEAN`; every noise class ignored; each change gives the exact field path; same difference = same finding ID |
| T2 | Ownership + policy + preclassify | allowed-verdict sets correct; unsafe → only `UNSAFE`; unknown actor stays `UNKNOWN`; no provenance → no `ADOPT_CANDIDATE` |
| T3 | Investigator with scripted provider | valid answer inside the set accepted; outside-set, bad JSON, timeout → `NEEDS_HUMAN`; a single allowed verdict makes **no** model call |
| T4 | Steward with fake coding agent/GitHub/Sonar | good edit → draft PR; forbidden-file edit rejected; no-change handled; hang killed at timeout; Sonar `ERROR`/none never shown as passed; at most 2 repair tries; PR created once |
| T5 | Tool permission matrix | each agent's tools match its allowlist; no registered tool mutates the cluster; every call logged |
| T6 | Cluster guard | refuses production-like context, wrong cluster ID, and a writable identity; permissions list matches Section 7.6 |
| T7 | Omega handoff + recovery | observer → investigator → steward handoff on fixtures; SIGKILL while the fake coding agent works → `resume` keeps the Run ID, skips finished steps, leaves exactly one branch/PR, no duplicate report/audio/delivery |
| T8 | Session | duration parsing; `DRAINING` behaviour; no prompts during a run (stdin closed); gap detector flags a simulated suspend |
| T9 | Dawn Brief | facts → scripts → validator catches an injected false number; three distinct audio files; TTS failure still delivers text; Discord/Telegram payload shapes |
| T10 | Agent renaming | names change in logs, scripts, report, PR signature; invalid/duplicate rejected; IDs and paths unchanged; `resume` keeps original names; `reset` restores defaults |
| T11 | CLI contract | `--help` lists all commands; `start` rejects bad flags clearly; `doctor` prints exact fixes for missing/old tools |
| T12 | **Provider adapter contract** | the same suite passes for every adapter (scripted, slow, failing, Omega-echo): structured output validated, typed errors, timeouts honoured, retries bounded, capabilities reported |
| T13 | **Provider switching** | switching an agent's profile via config/`providers set` changes the provider used with **no change to agent code**; agent tests pass unchanged against two different providers |
| T14 | **Coding-agent adapter execution** | task create/run/capture against `fake-tirion`: task ID, session ID, status, output, exit result, changed files, diff all captured; malformed result file → `failed` with raw output kept |
| T15 | **Tirion config and capability discovery** | flags are built only from the discovered capability matrix; missing flag → feature disabled with a warning, not an invented argument; configurable path and version-range handling; unknown version → extra validation mode |
| T16 | **Credential isolation** | canary secrets in env/config never appear in logs, evidence, prompts, task files, audio scripts or reports; the process environment given to the coding agent is an allowlist |
| T17 | **Unavailable/timeout states** | provider unauthenticated/unavailable/rate-limited/timeout and coding agent missing/denied/hung each produce the documented typed result and the documented agent behaviour; **no silent fallback** to another provider |
| T18 | Interrupted coding-task recovery | fake task interruption, reuse only verified result/session or isolate/rerun; no duplicate commit/branch/PR |
| T19 | Recovery across stages | interrupt observation, investigation, coding, Git/PR, report/audio and notification; same Run ID and completed work preserved |
| T20 | Ambiguous external effect | lost response after branch/PR/message; reconcile or mark UNKNOWN/NEEDS_HUMAN, never blindly repeat |
| T21 | Active duration | finite active time survives process/WSL interruption with UTC downtime; continuous survives until stop |
| T22 | Private/public boundary | private checkpoints/raw output stay in `~/.driftcourt`; repository logs/exports sanitized allowlists |
| T23 | Installation qualification | clean Ubuntu 24.04 and WSL2 install; doctor/init/rename/start-resume help require no developer-only dependency |

### 15.3 Real smoke tests (opt-in, labelled `LIVE`; `npm run test:live`; each skipped unless its env flag is set)
| # | Live test | Proves |
|---|---|---|
| L1 | Real Omega workflow in this project (keyless only if verified) + SIGKILL + `resume` | the selected Omega durable-workflow mechanism really works in DriftCourt |
| L2 | Use only the exact provider-status command found in installed Omega help, if present, plus structured-output round trip | prove configured provider; if disabled, mark not enabled and never invent a command or treat Echo as real reasoning |
| L3 | Real `tirion` runs a harmless edit (create `hello.txt`) in a temp worktree | task ID, session ID, status, output, exit result and changed files are captured |
| L4 | Tirion provider check | Tirion's own configured provider is used through its supported integration (evidence: result metadata or Tirion's status command; record which) |
| L5 | SonarQube: token validation and a real PR/branch gate read | the Sonar client works against the real API |
| L6 | Discord and Telegram test messages (Phase 6) | both initial channels work |
| L7 | Real Omega workflow kill/resume including in-flight step and same Run ID | persistent checkpoint restore, downtime and completed-step skip |
| L8 | Fresh Ubuntu 24.04/WSL2 install from published package | documented end-user install is reproducible |
Record every live result (command, date, pass/fail, tool versions, provider name) in `docs/INTEGRATION_FINDINGS.md`. A provider is called "supported" only after L2 passed for it.

Keep coverage ≥ 80% on new code. Every test must assert something that could really fail.

---

## 16. Build phases — Revision 3.1 (the only active sequence)

Follow these eight phases in order. Each needs reproducible evidence, tests, explicit owner review at its gate and a handover summary. No phase silently absorbs later work. The sequence follows risk/dependencies, not a fixed product run duration.

### Phase 0 — Final architecture and integration verification (no application implementation)
Inspect actual environment/repository; verify installed Omega/Tirion/Sonar capabilities and official rules/version-matched docs; compare Omega durability primitives; confirm active-time/downtime semantics, private/public storage, Git branch policy, runtime Tirion permissions, initial OS support and provider cost policy; consolidate decisions. **No source code, package installation, auth/config changes, commit or push.**
**Evidence:** lock/package versions; exact Omega declarations and CLI help; durability comparison; Tirion headless schema and safe permission probe design; Sonar plan/API needs; threat model; state/outbox design; supported platforms; decision register.
**Exit:** Phase 1 choices resolved or explicit blockers; speculative API/persistence claims marked MUST-VERIFY; owner separately approves Phase 1.

### Phase 1 — Minimal real Omega foundation and crash-recovery proof
Create minimum TS/test foundation; three small deterministic custom agent steps with stable IDs and typed GARUDA → RUDRA → KESHAVA handoffs; genuine Omega workflow, persistent run store/checkpointer, app operation journal/outbox; minimum run/name/config snapshot and finite/continuous clock. No production Kubernetes integration, full wizard, reports or broad notifications.
**Tests:** locked API compile; real local handoff; kill during each step; restart same Run ID; checkpoint restore, completed-step skip, in-flight reconciliation, downtime/remaining active duration, continuous mode, duplicate effects. Include actual process restart with installed Omega/store, not only fakes.
**Exit:** Omega workflow resumes from durable state; all identities execute through real Omega handoffs; completed safe steps do not repeat; uncertain effects are reconciled/blocked; record evidence. If unsupported, stop with exact limitation; do not substitute JSON files and call it Omega recovery.

### Phase 2 — Configuration, installation, doctor, security and full agent framework
Build `init`, config loader, provider/Tirion discovery (no credential management), stable IDs/display names, first-run selection and `start` overrides, tool registry/allowlists, redaction, storage migrations, private/public boundary, doctor/preflight, package metadata/install path and clean-environment test.
**Exit:** clean installs on Ubuntu 24.04 and Ubuntu 24.04/WSL2; names selectable/renamable and restored after resume; private state excluded from public output; secrets protected; tools denied outside allowlists; doctor gives exact fixes and never installs silently.

### Phase 3 — GARUDA and evidence collection
Implement read-only Kubernetes/Git collection, normalization, stable findings, watch/reconcile, health/optional metrics, ownership metadata and durable evidence.
**Exit:** clean/noisy/drift/unavailable fixtures and selected live read-only tests pass; no cluster mutation reachable; interruption recovery relists/reconciles and records gaps; unavailable is never CLEAN.

### Phase 4 — RUDRA investigation and policy
Implement deterministic ownership/provenance/policy/preclassification first. Optional provider reasoning only for genuinely ambiguous admissible cases; no paid model required for deterministic baseline.
**Exit:** five verdicts and fail-closed behavior pass; model cannot exceed allowed set; unconfigured provider still permits deterministic results and otherwise returns NEEDS_HUMAN; deterministic single verdict makes no model call.

### Phase 5 — KESHAVA, Tirion and SonarQube
Build task worktrees, CodingAgentPort, verified headless adapter, process/environment/permission restrictions, file-diff validation, YAML/schema/policy checks, feature-branch commit/push, idempotent draft PR and real Sonar PR gate retrieval. Gate remains unchanged; human review/merge stays external.
**Exit:** real harmless Tirion task and real draft PR only from isolated task branch; real Sonar result; missing/error/uncomputed never passes; interrupted task and Git/PR boundaries reconcile without duplicate branch/commit/PR; no Kubernetes credentials or cluster writes.

### Phase 6 — Dawn Brief, voice notes and initial notifications
Build facts-first report/validator, three agent voice notes, optional HTML player, delivery receipts/idempotency. Implement Discord/Telegram first; defer other adapters.
**Exit:** facts match records; distinct notes or honest unavailable status; TTS failure does not block text; both initial channels live-tested; interrupted report/audio/delivery reconciles without fabricated/duplicate receipts. Later adapters remain labelled deferred/untested.

### Phase 7 — Packaging, clean install and hackathon evidence
Finalize supported install/upgrade/troubleshooting, package, README/security/ownership/privacy docs, sanitized export, coverage, clean install/recovery, CI and unchanged Sonar gate. Separately capture qualifying unattended continuous run ≥6 hours with timestamped logs, genuine pull-the-plug recovery, public repo/license/README, Sonar project link, ≤3-minute demo and feedback form. Event duration does not alter product CLI semantics.
**Exit:** claimed platforms have install/recovery evidence; required tests/live checks recorded; unchanged main gate passes; event evidence genuine and inspectable; finite/continuous product modes remain supported.

### Cross-phase recovery acceptance matrix (mandatory)
| Kill point | Required resume behavior | Proof |
|---|---|---|
| GARUDA collection/watch/reconcile | persist committed observation; fresh resource version/full reconcile; record downtime/gap; never false CLEAN | real kill/restart with changed and unavailable interval |
| RUDRA reasoning | reuse committed verdict; retry only unresolved bounded request; preserve uncertainty | kill around request; one committed verdict |
| Tirion task | persist task/session metadata and prompt hash before dispatch; inspect result/worktree; resume only if proven safe, else quarantine/reset/rerun idempotently | kill actual worker, same run ID, inspect task evidence |
| Git branch/commit/push/PR | intent before effect; inspect branch/trailer/PR before retry; ambiguous response UNKNOWN; draft only, no base write/merge | kill after each boundary; one branch/commit/PR |
| Report/audio/notification | deterministic artifacts; provider idempotency/receipt lookup where supported; ambiguous result UNKNOWN/NEEDS_HUMAN | kill around ack and inspect receipt/count |
| Process/host/WSL restart | same Run ID and snapshots; skip completed/reconcile in-flight; preserve active remainder and report UTC downtime | real SIGKILL and supported WSL restart; no mock-only claim |

**Revision 2 traceability:** all still-valid requirements/tests are retained in active sections. Its contradictory duplicate phase sequence is removed; do not execute prior phase instructions.

### Cross-phase recovery acceptance matrix (mandatory)
| Kill point | Required resume behavior | Proof |
|---|---|---|
| GARUDA collection/watch/reconcile | persist last committed observation; reconnect from fresh resource version, full reconcile, record downtime/data gap; no false CLEAN | real process kill/restart with changed fixture and unavailable interval |
| RUDRA before/during/after reasoning | reuse committed verdict for same finding/version; retry only unresolved call under bounded policy; preserve uncertainty | kill around model request and assert one committed verdict |
| Tirion task | persist task identity/prompt hash before call; inspect result/session and worktree; resume only where installed contract proves safe; otherwise quarantine/reset isolated workspace and rerun idempotently | kill actual worker, relaunch same run ID, inspect task evidence |
| Git branch/commit/push/PR | intent ledger before effect; inspect remote branch, commit trailer, PR head and state before retry; never assume failure from lost response; retain draft/no merge | inject kill after each boundary and assert one branch/commit/PR |
| Report/audio/notification | deterministic artifacts keyed by content; delivery idempotency/receipt lookup where API supports it; unknown delivery remains uncertain/needs human, not blindly repeated | kill before/after effect acknowledgement and inspect count/receipt |
| Process/host restart | same run ID, snapshotted names/config/schedule, skip completed workflow steps, safely inspect in-flight steps, report downtime in UTC; continuous mode remains until explicit stop | real SIGKILL plus supported host restart test; no mocked-only claim |


### Superseded Revision 2 phase sequence (preserved for traceability; DO NOT EXECUTE)

The following Revision 2 phase text is retained as historical traceability only, not as an active roadmap or requirements source. It is superseded by the eight Revision 3.1 phases above. Do not execute it or carry forward its ordering, API assumptions, dependency claims or acceptance numbering. If any legacy line conflicts with active Revision 3.1, Revision 3.1 controls. This archival text grants no implementation authority.

#### Legacy Phase 0 — Foundations and integrations (superseded)
**Goal:** the integration layers exist, are proven with fakes **and** with real smoke tests, and CI/Sonar are green.
**Sequence**
1. **Environment inspection** (Section 3.1). Run checks for Node, npm, git, Tirion, gh, jq (others later). Write `docs/PREREQUISITES.md` from real findings. Stop at H1 if a class 1 tool is missing/too old.
2. **Repository and TypeScript foundation:** `npm init`, TS `strict`, ESLint, vitest with coverage, `bin` entry, MIT `LICENSE`, `.gitignore`, `.env.example`, `package-lock.json`, npm scripts (`build`, `lint`, `test`, `test:live`).
3. **Configuration and secrets** (Section 4.6): layered loader, zod schema, secret references, redaction module, `~/.driftcourt` layout.
4. **Omega integration:** install the four project dependencies pinned; read `npx omega --help` and `omega init --help`; scaffold in a **scratch folder** (Section 8.2); study; implement `src/omega/` with a minimal real workflow of three deterministic steps and checkpoint/resume; record the API choices.
5. **Provider abstraction and registry** (4.3): `ReasoningPort`, `ProviderRegistry`, profiles from config, capability cache, typed errors.
6. **Adapters:** `OmegaProviderAdapter`, `ScriptedProvider` (+ variants), the shared **contract suite**.
7. **Coding-agent abstraction** (4.4): `CodingAgentPort`, types, `FakeCodingAgent`, `fake-tirion`.
8. **`TirionAdapter`** (Section 9): discovery, capability matrix, command builder, supervised execution, result parsing, changed-file/diff capture, timeout, cancel, recovery.
9. **Capability and version discovery:** persist to `~/.driftcourt/capabilities.json`; `doctor --write-findings` produces `docs/INTEGRATION_FINDINGS.md`.
10. **Integration health checks:** `providers check`, `coding-agent check`, `doctor` (Omega via `omega doctor --json`/`omega auth status`, provider, Tirion, git, gh auth, Sonar token).
11. **Fake-based contract tests:** T12–T18 (+ T5/T11 parts that exist).
12. **Real smoke tests** L1–L5 with the configured tools. **H2, H3, H4 happen here.** Permission-mode probe (9.4) included.
13. **SonarQube CI and gate:** workflow, `sonar-project.properties`, confirm plan type, gate `OK` on `main`.
14. **CLI and `doctor` skeleton:** `--help`, `doctor`, `providers`, `coding-agent`, `init` skeleton.

**Modules/files:** `src/config/`, `src/omega/`, `src/providers/`, `src/coding-agent/`, `src/security/redaction.ts`, `src/cli/`, `tests/fakes/`, `tests/contract/`, `tests/live/`, `docs/PREREQUISITES.md`, `docs/INTEGRATION_FINDINGS.md`, `docs/HUMAN_STEPS.md`, `.github/workflows/ci.yml`.
**Depends on:** Class 1 tools; H2–H4.
**External capabilities needed:** Omega packages; a configured reasoning provider; a configured Tirion; GitHub; SonarQube Cloud.
**Tests:** T12–T18 (mock); L1–L5 (real).
**Evidence:** `docs/INTEGRATION_FINDINGS.md` with versions, capability matrix, permission-mode result, live test outputs; CI run link; Sonar gate screenshot/URL.
**Exit criteria (all required):**
- A real minimal Omega workflow runs inside the DriftCourt project and resumes after SIGKILL (L1).
- The provider registry discovers and validates configured integrations; missing authentication produces a clear message (T17).
- At least one configured reasoning provider passes a real structured-output round trip (L2).
- Real Tirion executes a harmless task in an isolated temp workspace; task ID, status, output, exit result and changed files are captured (L3); Tirion's configured provider is used through its supported integration (L4).
- Different mock adapters pass the same contract (T12); switching provider needs no agent changes (T13).
- No secret leaks (T16).
- SonarQube analysis runs; the quality gate passes on `main` and is unchanged.
**Must not begin before this passes:** any agent implementation (Phases 1–5).

#### Legacy Phase 1 — Agent framework and GARUDA (superseded)
**Sequence:** (1) `AgentDefinition` loader + stable IDs + display profiles; (2) tool registry, permission enforcement, call logging; (3) typed handoff messages; (4) `KubeClientPort`, `FakeKube`, fixtures; (5) normalization, ownership loader, finding IDs; (6) redactor and evidence store (SQLite + hash-chained JSONL); (7) cluster guard with access-review checks; (8) collectors (watch, reconcile, health/metrics, git); (9) GARUDA as an Omega workflow with scheduling; (10) `doctor` additions (`kubectl` presence, cluster checks).
**Files:** `src/framework/`, `src/agents/observer.ts`, `src/collectors/`, `src/engine/{normalize,diff,ownership,fingerprint}.ts`, `src/storage/`, `src/security/cluster-guard.ts`, `tests/fixtures/`.
**Depends on:** Phase 0. **External:** none live (fake cluster).
**Tests:** T1, T5 (observer part), T6. **Evidence:** test output; sample hash-chained log; permission list vs Section 7.6.
**Exit:** fixtures produce `CLEAN`, exact finding paths, ignored noise; observer cannot call any non-read tool; cluster guard refuses unsafe identities/contexts; every scan result including `UNAVAILABLE` is persisted.
**Must not begin before:** Phase 2.

#### Legacy Phase 2 — RUDRA (superseded)
**Sequence:** (1) policy engine + `default-policy.yaml`; (2) ownership rules file with placeholders + `docs/OWNERSHIP.md`; (3) `preclassify`; (4) investigator prompt/schema; (5) `ReasoningPort` call with validation and fail-closed handling; (6) verdict store; (7) steward handoff message; (8) trend assessment; (9) `providers set` wiring so the investigator's profile is configurable.
**Files:** `src/agents/investigator.ts`, `src/engine/{policy,preclassify}.ts`, `config/*.yaml`.
**Depends on:** Phase 1, `ReasoningPort`. **External:** none live for default tests; L2 reused.
**Tests:** T2, T3, T12/T13/T17 as they apply to RUDRA. **Evidence:** verdict samples for each verdict type.
**Exit:** model output can never exceed the allowed set; a single allowed verdict triggers no model call; provider failures yield `NEEDS_HUMAN` with no silent switch; unknown actor stays `UNKNOWN`.
**Must not begin before:** Phase 3.

#### Legacy Phase 3 — KESHAVA (superseded)
**Sequence:** (1) worktree manager; (2) task-file builder; (3) steward workflow calling only `CodingAgentPort`; (4) diff allowlist and scope checks; (5) validators (YAML, schema, policy re-run, normalized comparison vs live); (6) commit/push with trailer; (7) GitHub PR create/update (draft, idempotent); (8) SonarQube client and gate mapping; (9) bounded repair loop (max 2); (10) outbox ledger usage; (11) outcome recording.
**Files:** `src/agents/steward.ts`, `src/integrations/{github,sonarqube}.ts`, `src/validation/`, `src/storage/ledger.ts`.
**Depends on:** Phase 2, Phase 0 adapters. **External:** fake GitHub/Sonar/Tirion for default tests; live L3/L5 reused.
**Tests:** T4, T5 (steward part), T14, T15, T18. **Evidence:** one fake end-to-end run report; one **real** run of a controlled task producing a draft PR on a scratch branch (recorded, labelled LIVE) if credentials exist.
**Exit:** forbidden edits rejected; no PR marked ready without passing tests, policy, comparison and a real `PASSED` gate; `NOT_COMPUTED` shown honestly; the steward never references a Tirion flag; no cluster write possible; no merge code exists.
**Must not begin before:** Phase 4.

#### Legacy Phase 4 — Omega durability and CLI (superseded)
**Sequence:** (1) session manager and lifecycle; (2) `start` flow with wizard and preflight; (3) deadline/drain/finalize; (4) checkpoints and `resume`; (5) idempotency across all effects; (6) gap detector, heartbeats, hash chain, `verify-evidence`; (7) `status`, `logs`, `stop`, `note`; (8) `agents` commands (list/rename/set/reset/preview) with overrides file; (9) `systemd` unit template; (10) provider/coding-agent info recorded in `run.json`.
**Files:** `src/session/`, `src/cli/`, `src/omega/workflows/`.
**Tests:** T7, T8, T10, T11, T17, T18 at integration level; L1 re-run against the full workflow.
**Exit:** SIGKILL mid-coding-task resumes the same Run ID with no duplicate branch/PR/report; renaming works everywhere and survives resume; the CLI never prompts after start.
**Must not begin before:** Phase 5.

#### Legacy Phase 5 — Dawn Brief and notifications (superseded)
**Sequence:** (1) `facts.json` builder; (2) script generator + validator; (3) TTS provider + Piper install path (class 3, after check) + cache; (4) HTML + Markdown report; (5) adapter contract and registry with plugin loading; (6) six adapters; (7) delivery with idempotency and receipts; (8) `channels list|test`; (9) **H5**, then live tests L6.
**Files:** `src/reporting/`, `src/tts/`, `src/notifications/`, `docs/ADD_A_CHANNEL.md`.
**Tests:** T9; adapter contract tests; L6.
**Exit:** a real brief with three audio files reaches Discord and Telegram; other adapters mock-tested and labelled; the validator catches false facts; no fabricated receipts.

#### Legacy Phase 6 — Packaging and final validation (superseded)
**Sequence:** (1) `doctor`/`preflight` polish and exact-fix messages; (2) `docs/PREREQUISITES.md`, README, SAFETY, OWNERSHIP, READ_ONLY_ROLE, ADD_A_CHANNEL, HOW_IT_WAS_BUILT final; (3) `export-evidence`; (4) coverage ≥ 80%; (5) `npm pack` + `npm install -g` from the tarball in a clean shell; (6) rerun L1–L6 and record; (7) final Sonar clean-up.
**Exit:** install works from a clean shell; all T1–T18 pass; live smoke results recorded; `main` gate green; README accurate about what is live-tested vs mock-tested.

---

## 17. Cut line
Defer later notification adapters (Slack, WhatsApp, Web Push, webhook), HTML polish, voice tuning beyond distinct clear notes, optional provider adapters and trend/metrics extras before core safety/recovery. Never cut genuine Omega recovery, evidence/policy, read-only cluster, scoped real agents/handoffs, Tirion work, real Sonar gate, user-configured finite/continuous modes, same-Run-ID recovery, idempotency, renaming, facts-first report or the event's six-hour evidence when submitting. Event evidence is not a product runtime requirement.

---

## 18. Hackathon compliance and README
- Public GitHub repo created during the event window, **MIT license**, no secrets in history, Sonar gate green on `main` and never weakened.
- Tirion is the main build tool. `docs/HOW_IT_WAS_BUILT.md` records how Tirion was used phase by phase and **lists any other AI tools the human used** (for example for planning), as the rules require.
- **README must contain:** the exact promise; not a GitOps reconciler; prerequisites; install steps only for qualified Ubuntu 24.04 and Ubuntu 24.04/WSL2 targets; a short quick start; CLI table; agent rename example; reasoning/Tirion setup; safety model (read-only identity, draft PRs only, no merge); architecture and verdicts; actual provider/channel status; honest limits; evidence verification; Sonar project link; sanitized Dawn Brief. Mention other platforms only after clean-install and recovery qualification.

---

## 19. Definition of done
- [ ] Prerequisites policy followed: nothing installed without a check; no `sudo` by Tirion; `docs/PREREQUISITES.md` complete.
- [ ] Phase 0 integration proof passed (mock **and** real, labelled separately); `docs/INTEGRATION_FINDINGS.md` records versions, capabilities and live results.
- [ ] Agents depend only on `ReasoningPort`/`CodingAgentPort`; switching provider or Tirion setup needs no agent changes.
- [ ] `start` takes repo/base branch, manifest path, kube context, namespaces and exactly one finite `--duration` or `--continuous`; supports per-run display-name overrides, channels and voice; preflight runs before unattended execution.
- [ ] Finite duration counts active runtime only, preserves remaining active time through interruption and reports downtime separately; continuous mode persists until explicit stop.
- [ ] Three Omega agents with typed handoffs, per-agent tool allowlists, logged tool calls, fail-closed verdicts.
- [ ] Noise-free comparison proven by fixtures; ownership rules documented and placeholder-checked; deterministic safety policy; read-only identity proven by preflight.
- [ ] Tirion makes real allowlisted edits on isolated branches; draft PRs idempotent; real SonarQube results read; `NOT_COMPUTED`/`FAILED` never shown as passed; no auto-merge.
- [ ] Recovery passes for GARUDA, RUDRA, Tirion, Git/PR, reports/audio and notifications with same Run ID; uncertain effects are UNKNOWN/NEEDS_HUMAN, not blindly retried.
- [ ] KESHAVA writes only task feature branches and opens draft PRs; never writes base branch or merges. Tirion has least-privilege tested permissions, explicit environment allowlist and no Kubernetes credentials.
- [ ] Private checkpoints, DB and raw outputs stay under `~/.driftcourt`; public runs/evidence are sanitized allowlists.
- [ ] `agents rename/set/reset/list/preview` work everywhere names appear.
- [ ] Hash-chained evidence, heartbeats, gap detection, `verify-evidence`, `export-evidence`, `note`.
- [ ] Dawn Brief validated against `facts.json`; written report and three distinct voice notes; Discord/Telegram live-tested; later adapters deferred and labelled.
- [ ] T1–T23 pass; applicable L1–L8 live tests recorded separately; coverage ≥80%; unchanged main SonarQube gate passes.

---

## 20. Manual actions required from the human
| # | Action | When |
|---|---|---|
| M0 | Approve Revision 3.1 before Phase 0 and approve each implementation phase at its gate | before work / each gate |
| H1 | Run any `sudo` command Tirion prints for a missing class 3 tool | as needed |
| H2 | GitHub token / `gh auth login` | Phase 0 |
| H3 | SonarQube Cloud import; CI secret `SONAR_TOKEN`; read-only runtime token `DRIFTCOURT_SONAR_TOKEN` | Phase 0 |
| H4 | Configure the reasoning provider (`omega setup`/`omega login`) and Tirion's provider | Phase 0 |
| H5 | Discord webhook; Telegram bot + chat ID | Phase 6 |

## 21. Consolidated owner decisions and MUST-VERIFY register (Revision 3.1)

### Defaults carried into Revision 3.1
1. **Initial OS:** Ubuntu 24.04 and Ubuntu 24.04 under WSL2 only; other platforms require qualification.
2. **Package manager:** npm with lockfile; no pnpm.
3. **Development model/auth:** retain current Tirion sign-in/model; do not hard-code or manipulate credentials/settings.
4. **Tirion privacy:** session traces are currently set to **Not now**; do not change or ask the owner to reconfirm. DriftCourt does not change other users' privacy settings.
5. **RUDRA:** deterministic first; optional model only when useful; no paid reasoning requirement.
6. **Git:** task-specific feature branch only; after checks, draft PR may be created; human review/merge external.
7. **Names:** init selection, start overrides, later rename; stable internal IDs.
8. **Duration:** exactly one positive finite duration or continuous; finite active time pauses during downtime, remaining duration restored; report downtime.
9. **Recovery:** same Run ID; reconcile external effects; unknown outcome never blindly repeated.
10. **State:** private checkpoints/raw material in `~/.driftcourt`, sanitized run log/export only in repository.
11. **Report:** written brief plus three voice notes; audio failure does not block text.
12. **Channels:** Discord/Telegram first; other channels later.

### Decisions still requiring explicit owner answer
1. Which repository will typically be monitored? SonarQube must connect to the repository whose PR gate is read.
2. Exact retention/backup/encryption policy for private checkpoints, raw coding output and run records.
3. Which sanitized run logs/reports may be published; default should be opt-in export only.

### MUST-VERIFY before relying on technical claims
- Exact Omega 1.8.3 APIs/storage for workflow execution, typed handoffs, run store/checkpointer, runtime journals, epochs, queues, scheduling and recovery; persistence atomicity, checkpoint timing, replay and in-flight semantics, long-running workers and private state placement. Public docs and installed package versions may differ.
- Tirion 0.5.0.983+a793bae22837: full headless result schema, session/resume contract, permissions, cancellation, timeout, output, network/sandbox and Omega worker supervision. Use only locally verified flags. Safe unattended mode must be proven; otherwise coding tasks block.
- SonarQube actual account plan, PR eligibility, gate binding, scanner config, endpoints/scopes and runtime PR result access; unavailable results stay NOT_COMPUTED.
- Clean install/recovery for every claimed OS, 8 GB RAM/WSL restart behavior and whether systemd is available; package/binary and runtime-vs-dev dependencies.
- Current licenses/terms/privacy/limits for TTS and channels; event status/deadline at submission.


### Decisions needing owner approval (assumptions are not approvals)
The decisions previously listed in Revision 3 are superseded by the Revision 3.1 defaults and three explicit owner decisions above. Do not treat the old list as additional active questions or contradict the selected defaults.

### Additional MUST-VERIFY technical facts before implementation
- Exact installed Omega 1.8.3 workflow, agent, typed handoff, scheduler, persistence, checkpoint and resume signatures/semantics; durable store, completed/in-flight behavior, crash consistency, support status and optional keyless test provider. Public docs and local package versions can evolve independently; version mismatch must be checked against the exact installed package, not assumed from cookbook route availability.
- Omega CLI global is present (1.8.3), but project-local declarations and direct import/runtime proof must establish actual API. Local package versions are 1.8.3; npm ranges are caret ranges, so lockfile must govern reproducibility.
- Tirion installed 0.5.0.983+a793bae22837; installed help supports `--prompt`, `--format result-json`, timeout and permission-mode values. Exact JSON schema, session/resume behavior, unattended approvals, output capture and cancellation remain unverified. Do not assume other Revision 2 flags.
- Current supported Tirion coding-worker arrangement inside Omega and safe permitted permission mode; no credentials or cluster access passed to worker.
- SonarQube Cloud account plan, project branch/PR eligibility, current quality-gate binding, scanner configuration, API endpoints/scopes and whether runtime PR result API is available. Current official docs confirm analysis/gates in general, not this project's plan/API result.
- Clean install and recovery on each claimed OS; 8 GB RAM and WSL2 sleep/restart behavior; systemd availability is not assumed.
- npm pack/global install behavior, actual CLI binary/package fields and required files.
- Licenses, security, privacy, retention and terms for chosen TTS/channels and any external provider.
- Actual current event schedule and submission form state at submission time; official page fetched 2026-12-20 states Dec 17–23, 2026, but event submissions and status must be checked again then.

## 22. Historical Revision 2 owner questions — not active decisions

The following questions are retained only for traceability. Revision 3.1 defaults above supersede the npm, provider and Tirion-trace questions. Only the monitored-repository question remains active above. Tool availability and TTS preference are Phase 0 checks/design matters, not approval questions. Do not ask the owner to reconfirm the Tirion trace choice.

1. **Package manager:** this plan uses **npm** (no pnpm). Confirm.
2. **Reasoning provider:** which provider/model do you want to configure first in Omega for RUDRA, and is it acceptable that it may be billed to you? Local models (ollama/lmstudio) are supported by Omega but may give weaker structured output.
3. **Tirion provider:** keep Tirion's own configured provider (default), or pin a profile/model through DriftCourt config?
4. **Which of `gh`, `jq`, `ffmpeg`, `kubectl` do you already have?** Tirion checks anyway; this only avoids interruptions.
5. **TTS:** Piper offline (default) acceptable, or do you prefer another engine?
6. **Time:** Phase 0 is larger than before. Confirm the timebox and that the cut line (Section 17) is acceptable if the deadline gets tight.
7. **Tirion trace/telemetry setting:** historical question superseded; current setting is Not now. Do not ask again or change it.
8. **Monitored repository:** will it be the DriftCourt repo itself or a separate one? A separate repo not connected to SonarQube yields `NOT_COMPUTED` PR results.

## 23. References and evidence basis — re-check current versions

**Official Omega durability references:**
- Durability concepts: https://docs.futureagi.com/docs/omega/concepts/durability/
- Durable runs: https://docs.futureagi.com/docs/omega/orchestration/durable-runs/
- Workflow state/checkpointer: https://docs.futureagi.com/docs/omega/how-to/workflows/keep-workflow-state-on-a-thread
- Governed runtime: https://docs.futureagi.com/docs/omega/concepts/governed-runtime


**Official event facts fetched 2026-12-20:**
- Event page: https://www.wemakedevs.org/hackathons/nightshift
- Rules: https://www.wemakedevs.org/hackathons/nightshift/rules
- Schedule: https://www.wemakedevs.org/hackathons/nightshift/schedule

**Official vendor references fetched/inspected 2026-12-20:**
- Omega docs landing: https://docs.futureagi.com/docs/omega
- Omega durability: https://docs.futureagi.com/docs/omega/concepts/durability/
- Omega durable runs: https://docs.futureagi.com/docs/omega/orchestration/durable-runs/
- Omega workflow state/checkpointer: https://docs.futureagi.com/docs/omega/how-to/workflows/keep-workflow-state-on-a-thread
- Omega governed runtime: https://docs.futureagi.com/docs/omega/concepts/governed-runtime
- Omega source: https://github.com/future-agi/omega
- Tirion: https://tirioncode.com/
- SonarQube Cloud docs: https://docs.sonarsource.com/sonarqube-cloud/

These pages are not proof of local installed API compatibility. Save version-specific local declaration paths, command output, test artifacts, source URLs, access date and limits in findings after approval. Tirion CLI output observed locally: `tirion --version`, `tirion --help`, `tirion help headless`, `tirion help sessions`; Omega local: `omega --version`, `omega --help`, `omega help --all`; project: `npm ls --depth=0 --json` and lockfile checks. Environment and dependency observations in this document are snapshots, not current guarantees.

## 24. Retained Revision 2 reference list (verify links and version alignment)
- Omega: docs.futureagi.com/docs/omega (quickstart, SDK API reference); `github.com/future-agi/omega` cookbook recipes 39, 41, 44, 45, 46, 52; the installed `.d.ts` files.
- Tirion: README at `github.com/tirioncode/tirion`; reference at tirioncode.com (`tirion help`, `tirion help <topic>` work offline).
- SonarQube Cloud: docs.sonarsource.com/sonarqube-cloud (subscription plans, GitHub integration, quality gates, web API).
- Kubernetes client for Node: `github.com/kubernetes-client/javascript`.
- Discord webhooks · Slack file uploads · Telegram `sendVoice` · WhatsApp Business Platform · Web Push API (official docs for each).
- WeMakeDevs Night Shift page and rules: wemakedevs.org/hackathons/nightshift (and `/rules`).

**Revision 3.1 execution boundary:** wait for the owner's review and approval before Phase 0 or any application code. The event's six-hour criterion applies to qualifying evidence only; DriftCourt itself must support any user-configured duration and continuous-until-stop operation.