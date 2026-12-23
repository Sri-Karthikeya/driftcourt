#!/usr/bin/env bash
# Clean install from a fresh copy, run the tests, optionally test channels. Writes a dated log.
set -uo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
mkdir -p "$root/evidence"
log="$root/evidence/proof-$(date -u +%Y%m%dT%H%M%SZ).log"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
failed=0
step() {
  echo "== $1" | tee -a "$log"
  shift
  if "$@" >>"$log" 2>&1; then echo "PASS" | tee -a "$log"; else echo "FAIL" | tee -a "$log"; failed=1; fi
}
tar -C "$root" --exclude=node_modules --exclude=dist --exclude=evidence --exclude=runs --exclude=.env -cf - . | tar -C "$work" -xf -
cd "$work" || exit 1
step "versions" bash -c 'node -v; npm -v; grep PRETTY /etc/os-release'
step "npm ci" npm ci
step "build" npm run build
step "tests" npm test
step "recovery tests" npm run test:recovery
step "package" npm pack
step "install package" npm install -g --prefix "$work/prefix" ./driftcourt-*.tgz
step "installed CLI runs" "$work/prefix/bin/driftcourt" --help
if [[ "${1:-}" = "--channels" ]]; then
  step "live channel test" "$work/prefix/bin/driftcourt" channels test --notify "${2:-discord,telegram}"
fi
echo "Log: $log"
exit "$failed"
