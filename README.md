# DriftCourt

**Understand drift. Preserve approved hotfixes in Git. Never blindly adopt risky changes.**

DriftCourt is not a GitOps reconciler and never changes the cluster. This repository currently contains the Phase 1 Omega recovery foundation and Phase 2 configuration/security foundation; Kubernetes collection, report delivery, provider reasoning and Tirion task execution are not yet product workflows.

## Supported environments

The intended initial targets are Ubuntu 24.04 and Ubuntu 24.04 under WSL2. Clean-install and recovery qualification is still pending, so neither target is currently claimed as qualified.

## Development

Requires Node.js >=22.18, npm, and the locked dependencies. Run `npm ci`, `npm test`, and `npm run test:recovery`.

The built package exposes `driftcourt` via `npm link` or an installation from a verified tarball. `npm pack` is part of verification; public publishing is not performed by this project task.

## Current commands

| Command | Current behavior |
|---|---|
| `driftcourt init` | Creates private default config and an empty mode-0600 `.env` placeholder; never creates credentials. |
| `driftcourt doctor` | Checks installed runtime and CLI availability; prints exact fixes and never installs. |
| `driftcourt preflight` | Runs doctor checks and verifies private data directory availability. |
| `driftcourt agents list/rename` | Lists or changes configured display names; internal IDs remain stable. |
| `driftcourt coding-agent check` | Discovers Tirion version and checks installed headless help for `--prompt`. |
| `driftcourt start` | Validates duration mode and agent-name overrides only; does not start a cluster workflow. |

Configuration precedence: defaults, `~/.driftcourt/config.yaml`, project `.driftcourt/config.yaml`, supported `DRIFTCOURT_*` environment overrides, then command-line overrides. Config files contain references/settings only, never credential values. Store secrets outside config; no credential is requested or managed by this CLI.

Private working state is under `~/.driftcourt` by default and should not be committed. Public output is not implemented; use no raw state as public evidence.

## Safety and limitations

The tool registry enforces per-agent allowlists and rejects cluster-write tool registration. Agent IDs (`observer`, `investigator`, `steward`) are stable independently of display names. The current workflow remains deterministic and fixture-only. Do not use this project to operate a real cluster or repository yet.
