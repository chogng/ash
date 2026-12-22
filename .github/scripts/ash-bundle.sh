#!/usr/bin/env bash
# Install on the dedicated Linux guest alongside ash-source.py.
set -euo pipefail
[[ $GITHUB_REPOSITORY == chogng/ash && $GITHUB_SHA =~ ^[a-f0-9]{40}$ ]]
[[ $PWD == "$GITHUB_WORKSPACE" && $(pwd -P) == "$RUNNER_WORKSPACE/ash" ]]
bundle="$RUNNER_TEMP/ash-input/ash.bundle"
seed="$HOME/.cache/ash-ci/main.git"
stage=$(mktemp -d "$RUNNER_TEMP/checkout.XXXXXXXX")
# Only share immutable objects. Never reuse a previous job's config or hooks.
git clone --quiet --shared --no-checkout --branch main "$seed" "$stage"
git -C "$stage" remote set-url origin https://github.com/chogng/ash
git -C "$stage" fetch --quiet --no-tags "$bundle" HEAD
[[ $(git -C "$stage" rev-parse FETCH_HEAD) == "$GITHUB_SHA" ]]
git -C "$stage" checkout -q --detach "$GITHUB_SHA"
find . -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
shopt -s dotglob
mv "$stage"/* .
