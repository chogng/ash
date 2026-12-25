#!/bin/bash
set -euo pipefail
source_root=${VSCODE_ROOT:-/Volumes/1t/vscode}
npm install --prefix "$(dirname "$1")" --ignore-scripts --prefer-offline --no-audit --no-fund --no-save sinon@12.0.1 >&2
npm exec --yes --package=esbuild@0.27.3 -- esbuild vscode.mjs --bundle --platform=node --target=node24 --format=esm --external:sinon --tsconfig="$source_root/src/tsconfig.base.json" --alias:vs="$source_root/src/vs" --outfile="$1"
