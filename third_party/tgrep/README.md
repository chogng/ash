# tgrep

Ash bundles [tgrep](https://github.com/microsoft/tgrep) for file and content search.
[`ash-tgrep`](../../crates/tgrep) manages processes, worktree leases and versioned index directories.
The engine owns indexing, file watching and queries.
For Git worktrees, Ash passes the [managed policy](../../crates/tgrep/managed-policy.json)
packaged alongside tgrep directly to `--shared-policy`.

[`runtime-lock.json`](runtime-lock.json) defines the Ash runtime version, upstream commit, targets and checksums.
The [build script](../../build/lib/tgrep.py) verifies the inputs, applies [the patch](ash-runtime.patch) and builds with `cargo --locked`.
It sets `ASH_TGREP_VERSION` for `tgrep --version`. Upstream Cargo package versions stay unchanged.

## Update

In a clean upstream checkout, set `$out` to the absolute path of this directory and `$commit` to the selected revision.

1. Archive the source without benchmark results to stay within the repository blob limit.

   ```sh
   git -c core.autocrlf=false archive --format=tar.gz -o "$out/source.tar.gz" "$commit" -- . ':(exclude)scripts/benchmark-results'
   ```

2. Rebase and stage the Ash patch against that commit. Keep the shared [fuzzy ranking](../../crates/file-search/src/ranking.rs), [glob matching and ordering](../../crates/file-search/src/glob_match.rs) and [directory rules](../../crates/file-search/src/discovery.rs) outside the patch.

   ```sh
   git -c diff.suppressBlankEmpty=true diff --cached --binary "$commit" --output="$out/ash-runtime.patch"
   ```

3. Update the version, commit and affected SHA-256 digests in the lock. Run `pnpm run prepare:backend` and `just verify ash-tgrep` from the Ash root.
