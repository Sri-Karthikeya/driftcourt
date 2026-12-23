# DriftCourt

<p align="center">
  <strong>Understand drift. Investigate changes. Preserve approved fixes.</strong>
</p>

<p align="center">
  An evidence-driven Kubernetes change-governance system that helps teams understand differences between Git and live infrastructure, investigate their impact, and safely propose approved changes back to Git.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-Project-blue?logo=typescript" alt="TypeScript">
  <img src="https://img.shields.io/badge/Node.js-%3E%3D22.18-green?logo=nodedotjs" alt="Node.js">
  <img src="https://img.shields.io/badge/Platform-Ubuntu%20%7C%20WSL2-orange" alt="Ubuntu and WSL2">
  <img src="https://img.shields.io/badge/License-MIT-lightgrey" alt="MIT License">
</p>

---

## The problem

A Kubernetes cluster and its Git repository are expected to stay aligned, but operational changes can create differences. During an incident, an engineer might change a live Deployment to restore service, only for GitOps reconciliation to revert it. A manual change can also remain in the cluster and affect application behaviour after a deployment.

Not every difference is a mistake: autoscalers, operators, and other controllers legitimately manage selected fields. The important question is not only **whether Git and the cluster differ**, but **what caused the difference, whether it is safe, and what should happen next**.

Related reports and discussions:

- [Argo CD discussion #25952](https://github.com/argoproj/argo-cd/discussions/25952) — detecting manual live changes and choosing whether to preserve or revert them.
- [Kubernetes issue #136586](https://github.com/kubernetes/kubernetes/issues/136586) — a report about a manually added environment variable persisting after `kubectl apply`.
- [Flux drift-detection engineering post](https://v2-9.docs.fluxcd.io/blog/2026/08/ignore-rules-drift-detection/) — controller ownership and drift-detection behaviour.

## What is DriftCourt?

DriftCourt observes desired configuration in Git and actual Kubernetes state, investigates differences using evidence and safety policies, and recommends an appropriate next step. For eligible changes, it can prepare a validated Git pull request for human review.

DriftCourt complements GitOps tools such as Argo CD and Flux; it does not replace their reconciliation capabilities.

Its guiding principles are:

- **Understand before acting:** collect and investigate evidence before proposing a change.
- **Respect ownership and safety:** distinguish controller-managed fields and policy violations from potential adoption candidates.
- **Keep humans in control:** propose reviewable Git changes instead of blindly changing the cluster or automatically merging pull requests.

## The three agents

| Agent | Responsibility | What it does |
| --- | --- | --- |
| **Scout** | Observation | Reads Git manifests, collects live Kubernetes resources, compares their state, and records findings. |
| **Analyst** | Investigation | Examines evidence, field ownership, and configured policies to determine an appropriate verdict. |
| **Builder** | Change proposal | Handles eligible adoption tasks in an isolated Git worktree, validates changes, and prepares a draft pull request. |

These are configurable display names. The stable internal agent IDs are `observer`, `investigator`, and `steward`.

```mermaid
flowchart TD
    A["Git manifests"] --> B["Scout"]
    C["Live Kubernetes cluster"] --> B
    B --> D["Evidence and findings"]
    D --> E["Analyst"]
    E --> F{"Investigation verdict"}
    F --> G["Controller-managed / No action"]
    F --> H["Unsafe / Human review"]
    F --> I["Eligible adoption candidate"]
    I --> J["Builder"]
    J --> K["Isolated Git worktree"]
    K --> L["Tirion coding task"]
    L --> M["Validation and checks"]
    M --> N["Draft Git pull request"]
    N --> O["Human review"]
```

### Scout — Observe

Scout collects desired state from Git and live state from Kubernetes. It compares resources and records available evidence, including field-level differences, resource versions, field-manager ownership, application health, optional workload metrics, warnings, and collection gaps. Kubernetes access for observation is read-only.

### Analyst — Investigate

Analyst evaluates Scout's findings using deterministic classification and configured safety policies. An optional reasoning provider can assist when multiple verdicts are admissible; it cannot override deterministic safety policies or invent evidence. Kubernetes field-manager metadata is not treated as proof of a human identity.

| Verdict | Meaning |
| --- | --- |
| `CONTROLLER_MANAGED` | The field matches a configured controller-ownership rule. |
| `ADOPT_CANDIDATE` | The change is eligible for a Git-side preservation proposal. |
| `DRIFT_REVIEW` | The finding requires further review. |
| `UNSAFE` | A configured safety policy blocks the proposed change. |
| `NEEDS_HUMAN` | There is not enough evidence for a safe automatic decision. |

### Builder — Build and validate

Builder receives only an eligible, evidence-backed adoption task. It works in an isolated Git worktree and can run configured validation, including manifest/schema checks, safety-policy re-evaluation, repository tests, and a fresh read-only comparison. Git publication and draft pull-request creation require explicit authorization. Builder does not merge changes or mutate the Kubernetes cluster.

Possible task outcomes include `READY_FOR_REVIEW`, `DRAFT_PENDING`, `BLOCKED`, `NEEDS_HUMAN`, and `FAILED`. A pull request is not guaranteed for every run.

## Key capabilities

- **Git-to-cluster observation:** compare desired manifests against live Kubernetes resources and identify field-level differences.
- **Ownership-aware investigation:** use available field-manager information and configured ownership rules.
- **Policy-driven decisions:** apply deterministic safety rules before a change can become an adoption candidate.
- **Controlled Git proposals:** use an isolated worktree and validation before preparing a human-reviewable draft PR.
- **Session recovery:** persist run state, inspect status, and resume interrupted sessions under the same run ID. Only active monitoring time counts toward a finite duration.
- **Tamper-evident evidence:** record observations and decisions using hash-chained evidence streams that can be verified.
- **Dawn Brief reporting:** generate `facts.json`, Markdown, and HTML reports with run details, findings, verdicts, evidence verification, gaps, and recommended next steps.
- **Notifications:** deliver reports through Discord, Telegram, HMAC-signed webhooks, the console, or local files.
- **Configurable run lengths:** finite durations accept units such as `10m` and `6h`; continuous and one-shot modes are also available.

## Project screenshots

### SonarQube Cloud quality gate

The supplied SonarQube Cloud screenshot shows the DriftCourt `main` branch quality gate as **Passed** at the time of capture. This is a point-in-time quality-gate result, not a claim that every test or production-readiness check has passed.

![SonarQube Cloud summary showing the quality gate passed for DriftCourt](docs/images/sonarqube-quality-gate.png)

### Discord Dawn Brief

This screenshot shows a Dawn Brief delivered to Discord. It is the recorded example run `dc-20261223T150200Z-ebc492`, which lasted **6m 2s**; it is not a six-hour run.

![DriftCourt Dawn Brief delivered to Discord for the recorded six-minute example run](docs/images/discord-dawn-brief.png)

## Architecture and technologies

| Area | Technology |
| --- | --- |
| Language and runtime | TypeScript, Node.js |
| Workflow orchestration | Future AGI Omega |
| Kubernetes integration | Kubernetes JavaScript client |
| Configuration | YAML and Zod |
| Session and task persistence | SQLite and durable local state |
| Coding agent | Tirion |
| Git operations | Git worktrees and GitHub pull requests |
| Quality gate | Optional SonarQube integration |
| Notifications | Discord, Telegram, and generic webhooks |

## Getting started

### Prerequisites

- Ubuntu 24.04 or Ubuntu 24.04 under WSL2 (intended initial environments).
- Node.js 22.18 or later, npm, and Git.
- A Kubernetes cluster and a Git repository containing its manifests.
- For Builder tasks: a working Tirion installation and appropriately authorized GitHub access.

Clean-install, recovery, and production qualification are still in progress. Do not infer production readiness from the supported-environment targets.

### Install and build

```bash
git clone https://github.com/Sri-Karthikeya/driftcourt.git
cd driftcourt
npm ci
npm run build
npm link
driftcourt init
driftcourt doctor
driftcourt preflight
```

Configure a dedicated read-only Kubernetes identity and kubeconfig before starting cluster observation. The complete k0s setup is documented in [QUICKSTART.md](QUICKSTART.md).

### Start a monitoring run

For example, start a six-hour run with one-minute scan intervals:

```bash
driftcourt start \
  --duration 6h \
  --interval 60s \
  --repo /path/to/demo-manifests \
  --branch main \
  --manifest-path k8s \
  --kubeconfig ~/.driftcourt/kubeconfig-observer \
  --kube-context driftcourt-k0s-observer \
  --namespaces demo \
  --observer-name Scout \
  --investigator-name Analyst \
  --steward-name Builder \
  --notify file,console
```

The report's recorded duration reflects the actual monitoring time. An interrupted run can be resumed; time while the process is stopped does not count toward its requested duration.

### Enable Builder

Builder is opt-in. To enable eligible Git-side change tasks, add the following flags to the monitoring command:

```bash
--enable-keshava \
--github-owner YOUR_GITHUB_USERNAME \
--github-repo YOUR_MANIFESTS_REPOSITORY \
--authorize-publish \
--authorize-draft-pr
```

For an optional SonarQube project, add `--sonar-project-key YOUR_SONAR_PROJECT_KEY`. Git publication and draft PR creation each require their own explicit authorization.

## Interrupted runs and recovery

Each run has a unique ID. Use it to inspect or resume a session:

```bash
driftcourt status <run-id>
driftcourt resume <run-id>
```

A graceful stop finalizes the current run segment and sends its configured notifications. A resumed segment also finalizes and delivers a report when it ends, so an interrupted-and-resumed run can produce more than one notification.

## Evidence and reporting

Each run generates a Dawn Brief in `runs/<run-id>/`:

```text
runs/
└── <run-id>/
    ├── dawn-brief.html
    ├── dawn-brief.md
    ├── events.log
    └── facts.json
```

Verify evidence, follow the event log, or regenerate a report:

```bash
driftcourt verify-evidence <run-id>
driftcourt logs <run-id> -f
driftcourt report <run-id>
```

Raw working state and task material are stored privately under `~/.driftcourt` by default. Keep that directory out of version control.

## Safety and design principles

- Kubernetes observation uses read-only access.
- The monitoring workflow does not mutate live cluster resources.
- Controller-managed fields are evaluated using configured ownership rules.
- Safety-policy decisions cannot be overridden by model reasoning.
- Missing evidence leads to review or a blocked decision, not invented certainty.
- Builder works in an isolated Git worktree with an explicit file allowlist.
- Git publication and draft PR creation require separate authorization.
- Pull requests are for human review; DriftCourt does not automatically merge them.
- Secrets belong in private environment configuration or their respective provider mechanisms, never in committed project configuration.

The default policy is a conservative starting point, not a universal security standard. Review it against the requirements of the cluster and application owners before use.

## Development

Requires Node.js 22.18 or later and the locked dependencies.

```bash
npm ci
npm run build
npm test
npm run test:recovery
```

## Project scope

DriftCourt focuses on the decision and Git handover workflow after a difference has been observed. It is not intended to replace Argo CD, Flux, or Kubernetes controllers. It does not claim every live change is unsafe, that every difference should become a pull request, or that field-manager metadata identifies the human who made a change.

Complete production and recovery qualification before relying on DriftCourt for critical infrastructure.

## License

This project is licensed under the [MIT License](LICENSE).
