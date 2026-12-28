#!/bin/sh
# End-to-end tests: the real server binary, the official MCP client and a real browser (docs/NODE.md).
#
#   e2e/run.sh              on the Barbecue node
#   e2e/run.sh --local      on this computer, each step through scripts/local.sh. It uses the Chromium that is
#                           already in ~/.cache/ms-playwright
#
# Arguments after that are those of `playwright test`, for example `e2e/run.sh --local trust graph`.
# Pictures of the views are in e2e/test-results/shots. From the node: scripts/node.py fetch e2e e2e/test-results/shots
# The node workspace is `e2e`; E2E_WORKSPACE changes it.
set -eu
cd "$(dirname "$0")/.."
root=$PWD
build_ui='cd ui && npm ci --no-audit --no-fund && npm run build'
prepare='npm ci --no-audit --no-fund && npx tsc --noEmit && rm -rf test-results'

if [ "${1:-}" = --local ]; then
  shift
  echo "[1/3] build the UI"
  scripts/local.sh sh -c "$build_ui"
  echo "[2/3] build the server, with the UI in it"
  scripts/local.sh cargo build -p monumentum-server
  echo "[3/3] browser tests"
  binary="${CARGO_TARGET_DIR:-$root/target}/debug/monumentum-server"
  exec scripts/local.sh sh -c 'cd e2e && eval "$1" && shift 2 && MONUMENTUM_BIN="$0" npx playwright test "$@"' \
    "$binary" "$prepare" -- "$@"
fi

workspace="${E2E_WORKSPACE:-e2e}"
version=$(sed -n 's/.*"@playwright\/test": "\([0-9.]*\)".*/\1/p' e2e/package.json)

echo "[1/2] build the UI and the server"
.dccs/bin/dccs run --profile tauri --workspace "$workspace" --timeout 1800 --label "e2e build" -- \
  "set -e; ($build_ui); cargo build -p monumentum-server"

echo "[2/2] browser tests"
# The arguments reach the shell of the node, so each one is quoted again.
args=""
for a in "$@"; do args="$args '$(printf %s "$a" | sed "s/'/'\\\\''/g")'"; done
.dccs/bin/dccs run --image "mcr.microsoft.com/playwright:v${version}-noble" --workspace "$workspace" --timeout 1500 --label "e2e tests" -- \
  "set -e; cd e2e; $prepare; MONUMENTUM_BIN=/workspace/target/debug/monumentum-server npx playwright test$args"
