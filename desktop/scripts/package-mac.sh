#!/bin/bash
# Packs the built Mac app for a release: a .dmg for people, and the .tar.gz the
# app's own updater installs from.
#   desktop/scripts/package-mac.sh <Claude RPC.app> <version> <output folder>
set -euo pipefail
app=$1 version=$2 out=$3
here=$(cd "$(dirname "$0")/.." && pwd)
export COPYFILE_DISABLE=1 # no ._ files, which would break the signature

# Apple Silicon refuses an app without a valid signature, and the hardened
# runtime would stop the bundled CLI (Node) from starting.
codesign --verify --deep --strict "$app"
"$app/Contents/Resources/bin/claude-rpc" --version

mkdir -p "$out"
tar czf "$out/claude-rpc-$version-arm64.app.tar.gz" -C "$(dirname "$app")" "$(basename "$app")"

disk=$(mktemp -d)
trap 'rm -rf "$disk"' EXIT
cp -R "$app" "$disk/"
cp "$here/OPEN ME IF MACOS BLOCKS THE APP.txt" "$disk/"
ln -s /Applications "$disk/Applications"
hdiutil create -quiet -ov -volname "Claude RPC $version" -srcfolder "$disk" -format ULFO "$out/claude-rpc-$version-arm64.dmg"
ls -l "$out"
