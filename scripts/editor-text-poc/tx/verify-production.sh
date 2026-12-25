#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
POC=$(mktemp -d)
export POC
trap 'rm -rf "$POC"' EXIT
trap 'exit 1' INT TERM HUP
node verify-production.mjs
if [[ ${1:-} != bench ]]; then exit; fi
export VS_REV=cd27c7dff7c9c1f48444afd371454c442cb17ba0 VS_BUNDLE="$POC/vscode.mjs"
mkdir "$POC/source"
git -C "${VSCODE_ROOT:-/Volumes/1t/vscode}" archive "$VS_REV" src | tar -x -C "$POC/source"
VSCODE_ROOT="$POC/source" bash bundle-vscode.sh "$VS_BUNDLE"
node --expose-gc production-model.mjs
