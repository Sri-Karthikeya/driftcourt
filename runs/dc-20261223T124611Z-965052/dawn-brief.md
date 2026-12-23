# DriftCourt — The Dawn Brief

Repo: `/home/sri/projects/demo-manifests` · branch `main` · commit `c7053f6c0a65` | Shift: 2026-12-23T12:46:11.578Z → 2026-12-23T12:46:12.111Z (1s) | Cluster: `driftcourt-observer-ctx` · namespaces: demo | Run ID: `dc-20261223T124611Z-965052`

**Overall: ATTENTION NEEDED**

## The quick read
- GARUDA here. I monitored demo on driftcourt-observer-ctx for 1s across 1 scan(s): 0 clean, 1 drift, 0 unavailable. App health was UNKNOWN.
- RUDRA here. I evaluated 2 finding(s): 0 controller-managed, 1 adopt candidate(s), 0 drift review, 0 unsafe, 1 needing human review.
- KESHAVA here. No approved Git-only tasks were executed. Nothing merged, cluster untouched.

## What the crew saw
- Scans: 1 total (0 clean, 1 drift, 0 partial, 0 unavailable)
- Latest app health: UNKNOWN
- Gaps: None

## Decisions
- **Deployment/demo/web** `metadata.annotations` (FIELD, seen 1×) → **NEEDS_HUMAN** — Reasoning is unavailable; no deterministic single verdict applies, so human review is required.
- **Deployment/demo/web** `spec.replicas` (FIELD, seen 1×) → **ADOPT_CANDIDATE** — Deterministic policy found no blocking violation.

## Git work
No Git-only PR tasks were executed. Nothing merged, cluster untouched.

## Needs your attention
- 1 finding(s) require human review (NEEDS_HUMAN).

## Next move
Review the redacted findings in the Decisions section and decide whether to adopt or revert in Git.

## Disclosure
- Mode: once, stopped reason: once
- Agents: observer=GARUDA, investigator=RUDRA, steward=KESHAVA
- Cluster ID: `b5d8ed1f15fb4887875c53d4a11ab07ed6dd6be7938d630155604a1b18341694`
- Warnings:
  - ADOPT_CANDIDATE Deployment/demo/web spec.replicas awaits --enable-keshava or human PR.

## Evidence & delivery
- Hash-chain integrity: **VALID** (observations:ok(1), findings:ok(2), health:ok(1), workload:ok(0), events:ok(6), verdicts:ok(2), investigator-events:ok(6))
- file: **sent** (id: /home/sri/projects/driftcourt-final/runs/dc-20261223T124611Z-965052/dawn-brief.html)
- Re-render: `driftcourt report dc-20261223T124611Z-965052`
