#!/usr/bin/env bash
# Builds the server and runs the official TypeScript client of MCP against it: HTTP, stdio and the bridge.
# Needs cargo, Node 22 and the npm registry. On a computer with little memory: scripts/local.sh scripts/test-sdk.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
target="${CARGO_TARGET_DIR:-$root/target}"
case "$target" in /*) ;; *) target="$PWD/$target" ;; esac

echo "[1/3] build monumentum-server"
CARGO_TARGET_DIR="$target" cargo build --manifest-path "$root/Cargo.toml" -p monumentum-server
echo "[2/3] install the client"
cd "$root/crates/server/tests/sdk"
npm ci --no-audit --no-fund
echo "[3/3] run the flows"
node flow.mjs "$target/debug/monumentum-server"
