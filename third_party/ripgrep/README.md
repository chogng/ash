# ripgrep runtime

Ash packages the upstream `rg` executable for shell commands and disk searches.
For directory searches, [`ash-search`](../../crates/search/src/ripgrep.rs)
also uses ripgrep's Rust libraries in process.

[`runtime-lock.json`](runtime-lock.json) is the release authority for the
upstream version, package-target mapping, archive size, SHA-256 digest, format,
and executable member. [The resolver](../../build/lib/ripgrep.py)
selects the verified artifact for [packaging](../../build/lib/package.py)
at `ash-path/rg[.exe]`.

Downloaded archives and extracted executables live below
`third_party/.cache/ripgrep/` and are not source controlled. An invalid cache
entry is discarded; a digest or size mismatch after download aborts packaging.
`--rg-bin` is an authoritative local override for release jobs that already
materialized or signed ripgrep.

The package copies `LICENSE-MIT` and `UNLICENSE` into
`ash-resources/licenses/ripgrep/`. When upgrading, check each official
release digest and the upstream licenses. Replace the `rustCrates` entry
with the versions from the same upstream release and update the workspace
dependencies and Cargo lock. The dependency check compares the selected
release with the resolved dependencies of `ash-search`. The search tests
compare results with the packaged CLI, unless `ASH_RG_PATH` overrides it.

```sh
just dependencies
just verify ash-search --profile ci-test
just test-python scripts
```
