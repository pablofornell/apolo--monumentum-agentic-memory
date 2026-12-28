#!/usr/bin/env bash
# Prints the notes of one version from CHANGELOG.md. It fails if Cargo.toml has a different version.
#   scripts/release-notes.sh 0.2.0
#   scripts/release-notes.sh --version     the version in Cargo.toml
set -euo pipefail
cd "$(dirname "$0")/.."

current=$(sed -n '/^\[workspace.package\]/,/^\[/s/^version = "\(.*\)".*/\1/p' Cargo.toml)
if [ "${1:?give a version, for example 0.2.0}" = --version ]; then
  echo "$current"
  exit
fi
if [ "$1" != "$current" ]; then
  echo "The tag says $1, but Cargo.toml says $current." >&2
  exit 1
fi
# From the heading of this version to the next one.
notes=$(awk -v version="$1" '/^## / { on = ($2 == version); next } on' CHANGELOG.md)
if [ -z "${notes//[[:space:]]/}" ]; then
  echo "CHANGELOG.md has no text below \"## $1\"." >&2
  exit 1
fi
echo "$notes"
