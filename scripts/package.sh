#!/usr/bin/env bash
# Builds the packages of the desktop app (.deb and AppImage) on the build node, docs/NODE.md, and puts them in
# release/. Run it on your machine; nothing is built here. The packages of a release come from
# .github/workflows/release.yml, not from here.
#   scripts/package.sh
# WORKSPACE: the workspace on the node [desktop-package].
set -euo pipefail
cd "$(dirname "$0")/.."
workspace=${WORKSPACE:-desktop-package}

echo "[1/3] Build on the node"
# The variables of the script below belong to the shell of the node.
# shellcheck disable=SC2016
.dccs/bin/dccs run --profile tauri --workspace "$workspace" --timeout 3600 --label "Package desktop app" -- '
  set -e
  (cd ui && npm ci)
  # Files of an earlier version must not go into this release.
  rm -rf release target/release/bundle
  mkdir release
  # The tools that make the AppImage are AppImages, and a container has no FUSE.
  (cd apps/desktop && APPIMAGE_EXTRACT_AND_RUN=1 cargo tauri build --ci --bundles deb,appimage -- --locked)
  cp target/release/bundle/deb/*.deb target/release/bundle/appimage/*.AppImage release/
  # The command line must be in the package.
  dpkg-deb -c release/*.deb | grep -E "^-rwx.* (\./)?usr/bin/monumentum$"
  dpkg-deb -f release/*.deb Package Version Architecture Depends
  (cd release && sha256sum -- *.deb *.AppImage >SHA256SUMS)
'

echo "[2/3] Fetch"
python3 -I scripts/node.py fetch "$workspace" release

echo "[3/3] Copy to release/ and check"
mkdir -p release
from=.dccs/artifacts/release
while read -r _ name; do
  cp -- "$from/$name" "release/$name"
done <"$from/SHA256SUMS"
cp -- "$from/SHA256SUMS" release/SHA256SUMS
(cd release && sha256sum -c SHA256SUMS)
chmod +x release/*.AppImage
ls -l release
