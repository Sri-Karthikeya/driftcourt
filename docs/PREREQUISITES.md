# DriftCourt prerequisites and human steps

**Phase 0 environment inspection.** Checked 2026-12-20 from the current WSL2 workspace. This file records observed tools and future phase requirements; it does not install, configure, authenticate, or claim support for any product capability.

## Required development prerequisites (Class 1)

| Prerequisite | Observed | Purpose / first needed | Where checked | Install guidance |
|---|---|---|---|---|
| Ubuntu 24.04 or Ubuntu 24.04 under WSL2 | Current host reports Linux on WSL2; exact Ubuntu release not verified | Initial supported OS; Phase 0 onward | Phase 0 environment inspection; later `doctor` and clean-install/recovery tests | Human-managed. Verify `lsb_release -a` or `/etc/os-release`; use Ubuntu 24.04. Other platforms are unsupported until qualified. |
| Node.js >=22.18 | v22.24.0 | Runtime/development | Phase 0; later `doctor` | Human-managed; use an approved Node distribution, no root install by DriftCourt. |
| npm | 10.9.9 | npm project and lockfile | Phase 0; later `doctor` | Bundled with Node or human-managed; pnpm is not used. |
| Git | 2.43.0 | Version control and later task-specific branches | Phase 0; later `doctor` | Human-managed; no Git branch or remote policy has yet been set in this zero-commit repository. |
| Tirion CLI | 0.5.0.983+a793bae22837 | Verified headless integration in later phases | Phase 0 help/version; later `doctor` | Human-managed. Do not change Tirion settings, sign-in, or credentials. |
| Official Omega CLI | 1.8.3 | Development help/setup only when verified | Phase 0 help/version | Human-managed. Never use unverified `npx omega`; never scaffold in the project root. |

All observed Class 1 tools are present at the listed versions, so the Phase 0 H1 missing-tool checkpoint is not triggered. The operating-system release itself remains unverified.

## Project/phase-specific dependencies

- Current direct dependencies, already present locally: `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory`, each resolved at 1.8.3. `package.json` ranges are `^1.8.3`; lockfile v3 pins current resolutions. Their exact compatibility and actual runtime behavior remain Phase 1 verification items. No install was run.
- SonarQube scanner belongs in GitHub Actions only (later CI work); it is not a local Phase 0 prerequisite. Account plan/project eligibility and actual gate/API access remain unverified.
- `gh` 2.103.3 is installed and `gh auth status` reports an active account with repo/workflow-related scopes. No token value was recorded. This is an observed authenticated state, not approval to access/change remote repositories.
- No reason to install `jq`, `kubectl`, `kubeconform`, `ffmpeg`, Piper/TTS, Docker, or other optional tools in Phase 0. Avoid installing them until a later phase justifies and verifies them.
- No provider is required for the deterministic RUDRA baseline. Optional paid reasoning requires explicit owner enablement; no provider cost limit or budget is configured/verified.
- Discord/Telegram credentials are only needed for live channel tests in Phase 6, not now.

## Exact human steps / checkpoints

- **H1 — Prerequisites:** not triggered by the observed Node/npm/Git/Tirion/Omega versions. Verify Ubuntu release before claiming support; if any Class 1 tool is missing/too old, the human installs the required version using its official instructions. No sudo or installation was performed.
- **H2 — GitHub:** before GitHub PR work, the owner chooses/authorizes the target repository and provides the needed fine-grained access by configuring `gh auth login` or a contents + pull-requests token scoped to that repository. Current `gh auth status` is only an observation.
- **H3 — SonarQube Cloud:** before Sonar setup/live gate work, the owner imports/chooses the monitored repository, confirms account plan and PR eligibility, configures CI `SONAR_TOKEN` as a GitHub Actions secret, and separately configures a read-only runtime token as `DRIFTCOURT_SONAR_TOKEN` in private local state. Never reuse the CI token. Do not disclose either token.
- **H4 — Optional reasoning provider:** no action for deterministic operation. If the owner enables model-assisted RUDRA, verify Omega's installed provider setup/API first and have the owner configure authentication directly; Tirion authentication stays separate. Never request, copy, or handle credentials.
- **H5 — Channels:** Phase 6 only; owner creates a Discord webhook and Telegram bot/chat ID if those live tests are authorized.

## Not changed in Phase 0

No application source, package metadata/lockfile, installed package set, auth, credentials, CLI/provider settings, Git config, branch, remote, or plan text was changed. No package installation or live provider, Sonar, Tirion task, GitHub write, or Kubernetes operation was performed.
