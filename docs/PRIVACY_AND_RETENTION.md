# Privacy and retention

DriftCourt's private operational state belongs under `~/.driftcourt` (or an explicitly configured absolute private data directory). It may contain local run snapshots, SQLite state, capability metadata, and raw runtime diagnostics. The project must not copy this directory wholesale into repository output.

The `.env` file is mode `0600`; the containing private directory is mode `0700`. It is a human-managed location only: DriftCourt does not generate, read back, display, rotate, or transmit credential values in Phase 2.

Configuration files are non-secret settings and references. Default private/public boundary is deny-by-default: no private file is exported as public evidence. Retention, backups and encryption-at-rest remain owner decisions and are not claimed as implemented.
