#!/usr/bin/env bash
# Restore only the candidate sent by the selection job.
set -euo pipefail
[[ $GITHUB_REPOSITORY == chogng/ash && $GITHUB_SHA =~ ^[a-f0-9]{40}$ ]]
seed="$HOME/.cache/ash-ci/main.git"
if [[ $RUNNER_OS == Windows ]]; then
  seed=C:/ci/ash-main.git
  RUNNER_TEMP=$(cygpath -u "$RUNNER_TEMP")
  RUNNER_WORKSPACE=$(cygpath -u "$RUNNER_WORKSPACE")
  GITHUB_WORKSPACE=$(cygpath -u "$GITHUB_WORKSPACE")
fi
[[ $PWD == "$GITHUB_WORKSPACE" && $(pwd -P) == "$RUNNER_WORKSPACE/ash" ]]
bundle="$RUNNER_TEMP/ash-input/ash.bundle"
stage=$(mktemp -d "$RUNNER_TEMP/checkout.XXXXXXXX")
# Only share immutable objects. Never reuse a previous job's config or hooks.
git clone --quiet --shared --no-checkout --branch main "$seed" "$stage"
git -C "$stage" remote set-url origin https://github.com/chogng/ash
git -C "$stage" fetch --quiet --no-tags "$bundle" HEAD
[[ $(git -C "$stage" rev-parse FETCH_HEAD) == "$GITHUB_SHA" ]]
git -C "$stage" -c core.autocrlf=false checkout -q --detach "$GITHUB_SHA"
find . -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +
shopt -s dotglob
mv "$stage"/* .
