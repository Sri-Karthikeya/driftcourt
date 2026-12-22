# Phase 0 integration findings — DriftCourt

**Captured:** 2026-12-20 (workspace inspection; official pages fetched the same date). **Scope:** Section 16 Phase 0 only. This is evidence and design, not application implementation or proof of runtime recovery.

## Environment and repository

- WSL2 Linux host: `Linux DESKTOP-R5K9MJH 6.6.87.2-microsoft-standard-WSL2 x86_64`. Exact Ubuntu release was not established; initial supported target remains Ubuntu 24.04 and Ubuntu 24.04 under WSL2 only.
- Node `v22.24.0`; npm `10.9.9`; Git `2.43.0`; Tirion `0.5.0.983+a793bae22837`; Omega CLI `1.8.3`; GitHub CLI `2.103.3`.
- `git status --short --branch`: `## No commits yet on main`; the plan files, `package.json`, `package-lock.json`, and existing `node_modules/` are untracked. There is no evidence of an owner-selected monitored repository, branch protection, or safe base-branch policy. Default design remains task-specific feature branches only, draft PR after checks, no base-branch writes/merge, but repository/branch protection requires owner confirmation before Phase 1 work that depends on it.
- `package.json`: `driftcourt@1.0.0`, ESM; direct deps use caret ranges for Omega Core/SDK/Memory at `^1.8.3`; current lockfile v3 and `npm ls --depth=0 --json` resolve all three to 1.8.3. Existing test script is the initial placeholder that exits 1. No app build or test was run as Phase 0 is verification-only.
- `gh auth status` returned an active GitHub account and listed scopes, but no credential value is retained here. No remote API write was attempted.

## Omega: installed API evidence and durability comparison

### Local evidence

- Installed `@future-agi/omega-core` package is 1.8.3; package exports show the root and workflow/store subpaths. SDK and memory packages are each 1.8.3; SDK metadata declares Node `>=22.18.0`.
- `node_modules/@future-agi/omega-core/dist/agent-flow.d.ts` declares `OmegaAgentFlow` with `run(input, options)` and `resume(input, options)`, and `createAgentFlow(options)`. Its comments call it checkpointable and say completed agents are not re-run on resume. This proves installed declarations only, not that the deployed configuration uses persistent storage, that checkpoint timing is crash-safe, or that in-flight effects are safe to repeat.
- `dist/workflow-thread-checkpointer.d.ts` declares `createWorkflowCheckpointer({store, durability, ...})`. Its comments describe `sync` writes before the next round; `async` writes in order alongside the run; `exit` writes only at run end and explicitly leaves no mid-run recovery checkpoint. It names in-memory, file, SQLite, and custom stores. This is promising API evidence but not a durability guarantee for any backend/configuration until tested.
- `dist/workflow-runs.d.ts` describes run records/checkpoints and a `WorkflowRunStore` with `save/get/list`; `saveIf` is conditional only where a store implements the atomic operation, with an explicitly non-atomic fallback otherwise. These signatures make backend atomicity/concurrency behavior a specific test requirement.
- `dist/durable-task-journal-store.d.ts` defines `compute`, `activity`, and `memory_write` steps and `started/succeeded/failed/compensated` states, with idempotency-key replay for succeeded results; it lists in-memory, file, and SQLite journal stores. This is per-step journal evidence, not blanket exactly-once handling of arbitrary external effects.
- Root declarations expose workflow stores, `createWorkflowCheckpointer`, and workflow-related surfaces. Presence/export is not proof that a chosen configuration is durable or crash-consistent. No direct import/compile/runtime recovery proof was done in Phase 0.
- Omega CLI `--help` shows setup, auth status, provider and workflow/run commands, but broad CLI help does not establish project SDK API compatibility. No setup/login/provider mutation or scaffold was run.

### Primitives compared (candidate map, not selection)

| Primitive | Potential responsibility | Phase 0 conclusion / risk |
|---|---|---|
| Workflow run store + checkpoint/checkpointer | Stable workflow identity and graph/state restoration; primary candidate in the plan | Local 1.8.3 declarations provide `createWorkflowCheckpointer`, sync/async/exit durability modes, and in-memory/file/SQLite store names. Verify actual file/SQLite implementation, atomicity, concurrent resume claims, crash timing and completed/in-flight semantics in Phase 1. In-memory state is not disk durability; `exit` explicitly cannot recover a mid-run process stop. |
| Durable task journal/epochs | Intent/replay/compensation for explicitly eligible repeated tool/effect steps | Local 1.8.3 journal type separates compute/activity/memory-write and replays succeeded idempotency keys. Not interchangeable with workflow checkpoints; test started/in-flight behavior, backend persistence, replay contract and compensation before use. Never assume arbitrary side effects are exactly-once. |
| Runtime tool journal | Replay protection for eligible tool calls | Local checkpoint declarations say hosts must persist journal metadata and resume with the same journal/run/epoch/tenancy. Narrow to eligible calls; does not cover all external effects or replace the app ledger/outbox. |
| Work queue / scheduler | Independently leased or scheduled work | Not a workflow checkpoint or an effect ledger. Use only if the concrete concurrency/scheduling need is verified and supported. |
| Governed runtime/process harness | Process accounting, sandbox/tool governance, receipts/audit | Official guide explicitly states the host process is not resumed after host death; it cannot alone satisfy killed-process workflow recovery. It is not the workflow checkpoint substitute. |
| DriftCourt application journal/outbox | Intent before external effect, durable completion ID, reconcile unknown outcomes against real world | Required alongside Omega persistence by the plan. Persist private operational state separately from sanitized public run/export artifacts. SQLite is the stated candidate, not an implemented or verified choice. |

**Recovery design:** use Omega for workflow identity/checkpoint and restoration; a separate private application journal/outbox records external-effect intent before dispatch and inspects the real effect before retry. Restore the same Run ID, skip only completed safe steps, reconcile in-flight effects, preserve uncertainty as UNKNOWN/NEEDS_HUMAN, and never call a checkpoint exactly-once. A genuine installed Omega persistent store/checkpointer and real process-kill test are still required in Phase 1; if no supported mechanism meets the recovery criteria, stop rather than substitute hand-written JSON and claim Omega recovery.

**Active-time design:** finite duration consumes active execution time only while DriftCourt is running/making progress; downtime pauses the remaining duration and is reported in UTC. Persist remaining time at bounded intervals and conservatively account for unrecorded crash time as downtime/uncertainty. Continuous mode persists until explicit stop. Exact timer, checkpoint and restart behavior remains unproved pending Phase 1.

## Tirion: observed headless surface and safe permission-probe design

### Local evidence

- `tirion --version` reports `0.5.0.983+a793bae22837`.
- `tirion help headless` says `--prompt` can use UTF-8 files; `--format jsonl` emits a versioned PromptWireEvent stream. It distinguishes access/access-profile (operation Allow/Ask/Deny policy) from `--prompt-permission-mode` behavior when no interactive UI exists. It explicitly warns `fail-on-ask` does not itself make the selected access policy stricter; it fails when that policy produces Ask.
- `tirion help sessions` documents interactive sessions/service and session commands, but this does not establish headless result schema, CLI session resume semantics, timeout/cancellation guarantees, worker supervision, or durable task recovery.
- Result JSON schema, result-file behavior, cancellation and safe unattended approvals were not proven. No task was launched and no Tirion config/auth/privacy setting was touched.

### Probe design (not run)

After owner approval and isolated scratch-worktree preparation, use only the exact flags printed by this installed help. First test denial with a disposable no-op task requesting a deliberately forbidden operation and confirm the request is denied/fails closed and captured. Then test a harmless, explicitly allowlisted file edit confined to one disposable file in a temp worktree; inspect exit/status, JSONL/result output, changed paths, and diff. Separately probe network, out-of-workspace, privileged, and unrelated-action denial with harmless attempts that cannot mutate real state. No credentials or cluster/cloud environment may be inherited or passed. Preserve logs with redaction. Do not infer `--format result-json`, `--result-file`, `--session-id`, `--resume-existing`, `--shell-sandbox`, or other options without confirming them in installed CLI help. If no safe unattended mode can be demonstrated, coding tasks stay BLOCKED/NEEDS_HUMAN.

## SonarQube Cloud: plan, CI, and runtime API needs

- No local scanner, Sonar project/account/plan, CI workflow, project key, token setup, quality-gate binding, or runtime result API was verified. The repo has no initial commit; no remote Sonar check or analysis was made.
- Official SonarQube Cloud GitHub Actions documentation confirms the general CI scanner workflow, project identification configuration, secretless or `SONAR_TOKEN` authentication paths, and waiting/failing CI on quality-gate result. This is general guidance, not proof of this repository's plan, account, project eligibility, or project gate.
- Official analysis-parameters documentation is generic and does not by itself establish runtime PR status access. Before runtime integration, verify account plan and public/private eligibility, PR/branch limits and base/head rules, exact project binding and unchanged gate, API endpoints/scopes/response schema for fetching PR analysis/gate, and how absent, pending, failed, stale, or errored responses map to NOT_COMPUTED/blocked (never pass by default). CI token and local runtime read-only token must remain separate.
- Current evidence does not resolve the owner's monitored repository or Sonar project. H3 human setup remains pending until the account/project is selected. No credentials requested or handled.

## Threat model (Phase 0)

Assets: private checkpoints, raw cluster/evidence and coding-worker output, credentials, repository contents/base branch, GitHub PR state, notification/report data, integrity of audit and run records. Trust boundaries: host/WSL and filesystem; Omega persistence/runtime; Tirion worker and its environment; monitored Git remote/GitHub; Sonar Cloud; Kubernetes (read-only collection); optional provider/channel services.

Threats: secrets exposed through prompts/logs/environment or public artifacts; untrusted worker/provider output causing out-of-scope file or network actions; confused deputy/base-branch write or merge; replay/duplicate external effects after crash; tampered or partial checkpoints/ledger; stale/incomplete observation reported as CLEAN; private state accidentally committed/exported; cost runaway; process/network privilege escalation.

Controls required by plan: private raw state under `~/.driftcourt`; sanitized opt-in repository export only; explicit worker environment allowlist and isolated task worktree; least-privilege access with fail-closed deny/ask behavior; no Kubernetes/cloud credentials to Tirion; read-only cluster path; feature branch and draft PR only; external-effect intent/outbox plus inspection before retry; redaction; finite timeouts/retry/cost bounds; unknown state stays UNKNOWN/NEEDS_HUMAN. Remaining assumptions: OS/file permissions, WSL recovery, encryption/backup/retention, actual Tirion sandbox/permission implementation, and remote API permissions have not been verified.

## Storage, outbox, and privacy boundary

- Private durable state: `~/.driftcourt` (workflow checkpoints, app operation ledger/outbox, raw evidence, task/session metadata, local capability results, local secrets by reference only). Apply restrictive OS permissions; exact encryption, backup, and retention are owner decisions still open.
- Repository/public boundary: only deliberately sanitized run logs/reports may be exported to the repository; default is opt-in. Never include raw evidence, credentials, private checkpoints, unredacted worker output, or tokens in Git.
- Outbox protocol from plan: before each external effect, record idempotency key, effect type, parameter hash and INTENDED state; after success store external ID and DONE. On restart inspect actual external state before retry; ambiguous effect remains UNKNOWN/NEEDS_HUMAN. Omega workflow checkpoint does not replace this journal.

## Consolidated decisions and blockers

Defaults carried forward: Ubuntu 24.04 + WSL2 only; npm + lockfile; preserve current Tirion auth/model and do not edit its settings; deterministic-first RUDRA/no paid provider requirement; task-specific feature branches and draft PR/no merge; stable internal IDs; finite active time pauses during downtime plus continuous-until-stop; same Run ID and reconcile unknown effects; private state with opt-in sanitized export; written brief + three voice notes; Discord/Telegram first.

Explicit owner answers still required by Section 21:
1. Typical monitored repository (also determines matching Sonar project and branch protection).
2. Exact retention/backup/encryption policy for private checkpoints, raw coding output, and run records.
3. Which sanitized run logs/reports may be published; default is opt-in export only.

Technical MUST-VERIFY before implementation: exact installed Omega 1.8.3 workflow/handoff/store/checkpointer/scheduler exports and persistence/replay/crash semantics; Tirion complete headless result schema, permissions, session/resume/cancel/timeout and safe unattended operation; Sonar account plan/PR eligibility/gate/API; clean installation/recovery and 8 GB/WSL behavior; actual runtime and package distribution metadata; costs/limits for any chosen provider or later TTS/channels. These are recorded as unknowns, not accepted assumptions.

## Evidence log

### Local commands / evidence

- `uname -a`; `node --version`; `npm --version`; `git --version`; `tirion --version`; `omega --version`; `gh --version`.
- `tirion help headless`; `tirion help sessions`; `omega help --all` (read-only help; no auth/config mutations).
- `npm ls --depth=0 --json`; read `package.json`, `package-lock.json`, installed Omega package metadata, and `node_modules/@future-agi/omega-core/dist/agent-flow.d.ts` / `dist/index.d.ts`.
- `git status --short --branch`; `gh auth status` (status only; credential value intentionally not saved).

### Official remote documentation (general claims only)

- Omega governed runtime: https://docs.futureagi.com/docs/omega/concepts/governed-runtime — says process/runtime state can be persisted with rootDir, but also that a host-killed process is not resumed. Does not prove the installed local workflow checkpoint integration.
- SonarQube Cloud GitHub Actions: https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/ci-based-analysis/github-actions-for-sonarcloud — confirms general CI integration and token/quality-gate wait guidance; not this project's account eligibility.
- SonarQube Cloud analysis parameters: https://docs.sonarsource.com/sonarqube-cloud/analyzing-source-code/analysis-parameters — general analysis setup only.
- Sonar docs routes for proposed quality-gate and PR-analysis pages returned 404 during fetch; no claims rely on those failed pages. Re-check current official links and version alignment before Phase 1/5.

## Phase 0 exit assessment

- **Deliverables:** environment/repository inventory, package versions, exact local declaration/help evidence, durability primitive comparison, Tirion schema/probe design, Sonar integration needs, threat model, state/outbox and time semantics, supported OS policy, decision register — documented above. `docs/PREREQUISITES.md` records prerequisite classes and H1-H5 steps.
- **Choices resolved or explicit blockers:** defaults are consolidated; three owner questions and the technical MUST-VERIFY items are explicit blockers/unknowns. No unsupported technical claim is presented as verified.
- **Phase 1 authorization at Phase 0 close:** pending. The owner subsequently approved Phase 1 on 2026-12-21; that approval does not authorize Phase 2.

## Phase 1 implementation and evidence (2026-12-21)

Implemented only the minimum Phase 1 foundation:

- Strict TypeScript 5.9.3 project build (`npm run build`) and built-in Node test runner; direct dependencies remain Omega 1.8.3. `@types/node` 22.20.8 and TypeScript 5.9.3 metadata declare Node >=14.17 for the compiler; Omega SDK declares >=22.18. Environment tested was Node 22.24.0.
- Stable custom step IDs `observer`, `investigator`, `steward` (GARUDA → RUDRA → KESHAVA), explicit versioned JSON handoff payloads, deterministic fixture-only operations, and a real installed Omega 1.8.3 workflow graph.
- Persistent Omega `FileWorkflowRunStore` with `createWorkflowCheckpointer({ durability: "sync" })`, stable thread ID, and a private-operation SQLite journal/outbox using WAL and `synchronous=FULL`. The app outbox persists INTENDED before deterministic work and DONE with result; keys and payload hashes detect conflicts and provide idempotent local reconciliation.
- Immutable run/name/config/duration snapshot, positive finite duration parsing, and a continuous mode represented without an end deadline. Checkpoint timestamps account for finite active time; resume time is added as conservatively estimated downtime without reducing remaining active time.

**Executed verification (original Phase 1 run, 2026-12-21):** TypeScript compile passed; 8 tests passed, 0 failed, 0 skipped. Coverage was 93.65% line, 74.83% branch, and 95.59% function across the Phase 1 output (each source file exceeded 80% line coverage). The targeted follow-up run below supersedes this as current evidence. Real recovery tests spawned Node child processes using the installed Omega packages and local temporary SQLite/file stores. Each worker was SIGKILLed while in-flight inside observer, investigator, or steward (after persisting the operation intent), then restarted with the same DriftCourt Run ID and same local fixture. All three runs completed with the expected typed chain. Each SQLite outbox ended with exactly three DONE rows; attempt counts were 2 only for the killed in-flight step and 1 for the other completed steps. Stored name/duration snapshot survived restart; finite remaining time stayed positive and observed downtime increased. A completed run was also invoked again and returned its stored result without rerunning the three outbox operations (all attempt counts remained 1).

**Targeted Phase 1 review follow-up (2026-12-21):** Added a strict pre-crash Omega run-record assertion and restored run-identity comparison for recovery points where Omega has already persisted its record (after the first completed step); the observer-entry crash occurs before Omega writes a run record, so that case can only assert a nonempty identity on completion. Added a real child-process SIGKILL after SQLite commits `DONE` and before the tool returns to Omega, followed by restart and assertions that the persisted evidence payload is reused with no new operation execution path. Added runtime shape checks for the three versioned handoff contracts, including nested evidence fields and matching nested/top-level run IDs, plus a snapshot/input run-ID mismatch regression test. No dependencies added.

**Targeted follow-up verification (exact command summaries):** `npm test` — build passed; 9 tests passed, 0 failed, 0 skipped. `npm run test:recovery` — build passed; 5 tests passed, 0 failed, 0 skipped. `node --experimental-test-coverage --test --test-concurrency=1 dist/test/*.test.js` — 9 tests passed, 0 failed, 0 skipped; line coverage 94.97%, branch coverage 76.44%, function coverage 96.39%. Per-source coverage: agents 93.94/73.33/100.00%; contracts 80.00/60.00/100.00%; duration 92.00/76.92/100.00%; snapshot 82.35/50.00/100.00%; store 97.65/75.00/94.12%; workflow 92.59/75.00/93.33% (line/branch/function). The `DONE` row's attempt counter increments on lookup during restart, so it is not a count of effect execution; the test verifies that the stored result remains intact and all rows end DONE after the replay path. No arbitrary external effect is exercised. Node emitted the experimental SQLite warning; the existing Omega tool-journal-absent warning remains applicable.

**Limitations/unfinished at this gate:**

- This proves the minimal workflow and fixture path on Node 22.24.0 / Omega 1.8.3 only. No claim is made for Node 22.18.0, Ubuntu clean install, WSL host restart, encryption, or retention/backup policy.
- Node 22.24 emits its experimental `node:sqlite` warning. Omega emitted `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` in the completed-run path: workflow checkpoints persist, while Phase 1's app outbox handles the deterministic step replay/reconciliation. No arbitrary external side effect was executed; production external-effect recovery is not proven.
- The three steps are deterministic local fixture logic; no Kubernetes, Git, provider, Tirion, GitHub, Sonar, report, or notification integration was attempted. KESHAVA deliberately returns BLOCKED for any differing fixture and makes no repository changes.
- The active-time model accounts between persisted checkpoint events and labels restart gap as conservative downtime; it is not a fully calibrated wall-clock/progress scheduler. Continuous mode is covered by clock-state tests, not an unattended-duration run.
- Phase 0 owner decisions remain unresolved: monitored repository/Sonar project, private-state retention/backup/encryption, and public sanitized-export policy. They were not guessed or changed.

**Phase 1 exit assessment:** genuine Omega storage/checkpointing and actual SIGKILL/restart passed for all three in-flight steps; the stable DriftCourt Run ID, completed-step skip evidence, local outbox reconciliation, typed handoffs, snapshots, finite/continuous clock behavior, and test output are recorded above.

## Phase 2 implementation and evidence (2026-12-21)

Implemented the Phase 2 configuration/security and framework foundation without starting Phase 3 collection or any real cluster/repository action:

- Added Zod + YAML config validation/merge with defaults → home → project → supported `DRIFTCOURT_*` environment overrides → CLI overrides. Config errors name affected keys; profiles contain settings/references only.
- Added `init`, `doctor`, `preflight`, `agents list/rename`, `coding-agent check`, and limited `start` duration/name validation. `start` deliberately does not execute a cluster workflow; that belongs to Phase 3. Tirion discovery checks installed version and exact local `help headless` output; no credential stores/settings are read or changed. Provider profiles are reported without probing auth.
- Added stable `AgentDefinition`s and typed schemas for observer/investigator/steward; a per-agent tool registry with allowlist denial and call logging; cluster mutation registrations are rejected.
- Added secret-pattern/known-value redaction helper, private data directory mode `0700`, config and empty `.env` mode `0600`, path containment helpers, and schema migration version 1. No secret values were generated or loaded. Private state has no public export path in Phase 2.
- Added package `bin`/files/engine/license metadata, MIT license, honest README and privacy/retention limits. Package tarball was installed offline under a temporary prefix and the installed CLI `--help` ran successfully. Existing dev CLI versions observed: Node 22.24.0, npm 10.9.9, Git 2.43.0, Omega 1.8.3, Tirion 0.5.0.983+a793bae22837. `/etc/os-release` identified Ubuntu 24.04.3 LTS; kernel identified WSL2.

**Phase 2 test evidence (final run):** `npm test` — TypeScript build passed; 17 tests passed, 0 failed, 0 skipped. `npm run test:recovery` — build passed; 5 tests passed, 0 failed, 0 skipped. `node --experimental-test-coverage --test --test-concurrency=1 dist/test/agents.test.js dist/test/phase2.test.js dist/test/workflow.test.js` — 12 tests passed, 0 failed, 0 skipped; total measured line/branch/function coverage 94.52/70.13/86.67%. New Phase 2 source line coverage: `cli.js` 96.43%, `config.js` 100.00%, `doctor.js` 95.06%, `framework.js` 90.67%, `security.js` 100.00% (each above 80%). A Phase 2 package tarball was installed offline into a clean temporary npm prefix and the installed `driftcourt --help` exited 0; npm reported 17 tarball files, 15.9 kB packed, and 7 packages installed. Package install proof covers Ubuntu 24.04 under WSL2 only (the current environment), not native Ubuntu 24.04; no separate fresh-machine/host qualification is claimed.

**Phase 2 remaining limitations:** The CLI `start` command validates inputs but does not start a session; `init` has selectable names by flags rather than an interactive wizard; no real provider auth or Tirion task was invoked; retention, backup and encryption remain owner decisions; there is no public export surface yet. Preflight is limited to Phase 2 local environment/private-state checks. These are not claimed as delivered integrations.

**Phase 2 exit assessment:** package metadata and the current WSL2 tarball install path were exercised, config/init/doctor/preflight/name selection and persistence, redaction/private boundaries, schema migration, and tool allowlists have tests. Native Ubuntu clean-install qualification is still required, and production session execution is Phase 3. No phase-3 integrations had started at that recorded Phase 2 checkpoint.

## Phase 3 implementation and evidence (2026-12-21)

Implemented the GARUDA collection core and durable observer evidence without changing the Phase 1 workflow contracts or Phase 2 configuration/package behavior:

- Added `Observer` scan and watch/reconcile service. It validates the selected Kubernetes context, private/loopback endpoint policy, monitored namespace UIDs and expected cluster identity; rejects wildcard, non-read, or writable permissions through SSRR/SSAR checks before collection. `KubernetesClient` exposes only namespace/resource/pod reads, service-proxy GET, permission reviews and watches—no Kubernetes mutation methods exist on this adapter.
- Added Git intent collection for the checked-out configured branch/root and YAML manifest path. It records commit/recent subjects, checks symlink and path containment, rejects malformed YAML, and keeps unsupported rendering visibly warned rather than pretending it was rendered.
- Extended normalization/diff evidence for ignored Kubernetes-generated metadata/status noise, quantity equivalence, autoscaler-owned replicas and exact nested paths. Findings have stable identity keys, SHA-256 desired/live fingerprints, occurrence counts, versions and previous-version links, ownership-rule matches, managed-field metadata, change reason, and explicit `UNKNOWN` human actor. Secret resources are not in the observed resource allowlist; ConfigMap `data` finding values are redacted before evidence persistence.
- Added application health proxy GET with a bounded timeout and optional pod/restart/autoscaler metrics. Partial collection and total unavailability are distinguished from `CLEAN`; failed collections never produce `CLEAN`.
- Added mode-0600 SQLite observer storage under a mode-0700 parent and five append-only, per-stream hash-chained JSONL files (`observations.jsonl`, `findings.jsonl`, `application-health.jsonl`, `workload-metrics.jsonl`, `events.jsonl`). Startup detects an unclosed watch session after process interruption, records a gap, and performs a fresh full reconcile. Resource-version expiry and watch closure also record a gap and relist. Hash verification rejects edited evidence; the chain is an accidental-edit detector, not third-party proof.

**Phase 3 verification (local fixtures):** `npm test` — TypeScript build passed; 26 tests passed, 0 failed, 0 skipped. `npm run test:recovery` — 5 passed, 0 failed, 0 skipped. Focused `node --experimental-test-coverage --test --test-concurrency=1 dist/test/observer.test.js` — 9 passed, 0 failed, 0 skipped; 91.21% total measured line coverage. Phase 3 source line coverage: observer 84.12%, Git reader 90.63%, Kubernetes port 100.00%, normalizer 86.79%, ownership 100.00%, cluster guard 91.91%, observer store 97.02%. Fixtures prove clean/noisy/drift/unavailable, exact paths and stable/revised findings, safety rejection for writable identity, health/metrics, redaction, interrupted/expired-watch relist behavior and tamper detection. Tests use a hand-written fake Kubernetes port plus temporary local Git repositories; they are not live-cluster proof.

**Phase 3 exit assessment / limitations:** Fixture-based clean/noisy/drift/unavailable, safety, evidence and watch-recovery criteria pass. No live read-only Kubernetes test was run: no target cluster/context and explicitly selected namespace/identity were provided for this review, so no live cluster was contacted and live RBAC/API compatibility remains unverified. The CLI `start` command remains the Phase 2 validation-only stub; the new observer is a callable service, not yet wired into an operational start/session workflow. Therefore the full Section 16 Phase 3 exit gate is **not fully verified**: selected live read-only validation is outstanding, and the CLI/runtime integration is not claimed as complete. Node 22.24 continues to emit the existing experimental `node:sqlite` warning; Omega's existing missing tool-journal warning remains in the Phase 1 recovery evidence.

## Phase 4 implementation and evidence (2026-12-21)

Implemented the RUDRA investigation/policy core while preserving the preceding phase work:

- Added validated deterministic policy configuration and preclassification. Safety-policy rules cover privileged mode, non-root, host paths/network/PID, capabilities, NodePort/LoadBalancer exposure, secret-like values, mutable `latest` images, resource limits, and readiness/liveness probes. Exceptions require exact resource/field scope, reason, and owner. Ownership/provenance determines the admissible verdict set before optional reasoning; missing provenance never enables adoption and actor attribution remains `UNKNOWN` unless evidence establishes otherwise.
- Added the five verdict outcomes (`CONTROLLER_MANAGED`, `ADOPT_CANDIDATE`, `DRIFT_REVIEW`, `UNSAFE`, `NEEDS_HUMAN`), runtime-validated provider decisions and typed/versioned verdict and steward-task payloads. Deterministic policy outcomes bypass reasoning. Provider selection is profile/registry based; bounded retries/timeouts and configured fallback are explicit in the result, invalid/out-of-set output and unavailable reasoning fail closed, and no implicit provider switch occurs.
- Added SQLite verdict persistence and separate hash-chained `verdicts.jsonl` and `events.jsonl` evidence streams. Verdicts are keyed by finding/version; repeated investigation returns the stored result without another provider call. Adoption handoff includes a single allowed manifest path, target/previous values, evidence reference and an idempotency key. Prompts and recorded model explanations are redacted.
- Added provider profile selection wiring without persisting credentials or changing agent identity. Optional adapters are injected behind the reasoning port; the deterministic default requires no configured provider.

**Phase 4 verification (local tests):** `npm test` — TypeScript build passed; 36 tests passed, 0 failed, 0 skipped. `npm run test:recovery` — build passed; 5 tests passed, 0 failed, 0 skipped. `node --experimental-test-coverage --test --test-concurrency=1 dist/test/investigator.test.js` — 10 passed, 0 failed, 0 skipped; focused total coverage 88.91% line, 80.91% branch, 86.89% function. Focused source line coverage: investigator 97.80%, policy 100.00%, preclassify 100.00%, reasoning port 91.67%, verdict store 88.00%, config 96.81%. Tests exercise deterministic `UNSAFE` and `CONTROLLER_MANAGED`, constrained provider `ADOPT_CANDIDATE`/`DRIFT_REVIEW`/`NEEDS_HUMAN`, no-call deterministic results, unknown-provenance refusal, invalid/out-of-set output, provider failures/timeouts, explicit fallback, provider switching through the same investigator, secret redaction, policy hazards/exceptions, typed/idempotent steward handoff, and integrity verification for both evidence streams. The two existing runtime warnings remain: experimental Node SQLite and Omega's absent durable tool journal in recovery tests.

**Phase 4 exit assessment / limitations:** The Section 16 Phase 4 exit criteria are **verified by local fixture tests**: all five verdict classes are exercised; the provider cannot widen the preclassified allowed set; deterministic single-verdict cases make no reasoning call; the default unconfigured-provider path still returns deterministic outcomes and otherwise fails closed to `NEEDS_HUMAN`; provider failures do not silently switch adapters. Provider switching and explicit fallback are covered by scripted adapters. No live paid/provider integration was configured or called; this phase's deterministic baseline and local adapter contracts do not establish remote provider authentication, live structured-output compatibility, or service availability. `start` is still the validation-only CLI stub and does not schedule the observer/investigator workflow; that integration remains outside the Phase 4 deliverables. No Kubernetes or Git/GitHub/Sonar/Tirion action was performed.
