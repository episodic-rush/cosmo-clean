#!/usr/bin/env bash
#
# Runs the hermetic test suite.
#
# The repository is a pnpm monorepo whose per-package `test` scripts invoke
# `vitest` from the package's own node_modules. On a fresh checkout those
# directories do not exist yet, so this script makes sure the dependencies for
# the package under test are installed before handing over to vitest.
#
# Target selection:
#   * default            -> runs the CDN app in-process (no network, no S3)
#   * TEST_BASE_URL=...  -> runs the same suite against a deployed CDN over HTTP
#
set -euo pipefail

cd "$(dirname "$0")/.."

PKG_DIR="cdn-server/cdn"
PKG_NAME="@wundergraph/cosmo-cdn"

# Install only when the test runner is not already available, so repeat runs and
# offline runs stay fast.
if [ ! -x "$PKG_DIR/node_modules/.bin/vitest" ]; then
  echo "==> Installing dependencies for $PKG_NAME"

  # A filtered install prunes catalog entries it does not need, which rewrites
  # pnpm-lock.yaml and shows up as unrelated churn. Snapshot the lockfile and
  # put it back afterwards; node_modules is already materialised by then.
  LOCKFILE="pnpm-lock.yaml"
  LOCK_BACKUP=""
  if [ -f "$LOCKFILE" ]; then
    LOCK_BACKUP="$(mktemp)"
    cp "$LOCKFILE" "$LOCK_BACKUP"
  fi

  restore_lockfile() {
    if [ -n "$LOCK_BACKUP" ] && [ -f "$LOCK_BACKUP" ]; then
      if ! cmp -s "$LOCK_BACKUP" "$LOCKFILE"; then
        cp "$LOCK_BACKUP" "$LOCKFILE"
      fi
      rm -f "$LOCK_BACKUP"
    fi
  }
  trap restore_lockfile EXIT

  # --ignore-scripts keeps the install hermetic (no postinstall codegen/builds).
  pnpm install --filter "$PKG_NAME" --ignore-scripts

  restore_lockfile
  trap - EXIT
fi

if [ -n "${TEST_BASE_URL:-}" ]; then
  echo "==> Running test suite against remote target: $TEST_BASE_URL"
else
  echo "==> Running test suite against in-process app (local mode)"
fi

cd "$PKG_DIR"
exec ./node_modules/.bin/vitest run "$@"
