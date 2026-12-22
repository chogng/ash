# CI responsibilities

`blocking-ci.yml` selects required product checks from `.github/ci-workflows.json`.
App Server library and real-process tests run in `app-server.yml`, independently
of frontend success. Existing stdio/SSH lifecycle coverage lives with those tests.
`rust-warnings.yml` retains compilation checks and the TUI suites.

Dedicated Linux and Windows jobs use the platform pool. The local Cargo action
chooses an SSD target by task. The registry, Git dependencies, verified build
inputs and sccache are shared within each guest. Concurrent copies of a task
wait for the runner to release its job temporary files before reusing the same
target. Only small pool smoke probes use separate overflow directories.
Linux Backend and CLI jobs copy each fresh checkout under the leased target
after restoring unchanged input timestamps. This keeps Cargo's absolute paths
stable across workers without carrying deleted sources into the next run.
Linux Backend, CLI and TUI test builds omit debug information to reduce
binary hashing during process startup and limit SSD use.
The guest maintenance job uses the same allocator lock and Cargo leases.
It retires unused task profiles after seven days and overflow profiles after
one hour. Disk pressure reclaims idle overflow profiles first, then older task profiles.
A compiler change retires incompatible outputs on the next use.

For trusted x64 jobs, install `ash-source.py` from `.github/scripts` on both
guests. History checks use a local bare repository at
`~/.cache/ash-ci/main.git` on Linux or `C:/ci/ash-main.git` on Windows.
Each repository needs a `main` branch containing the
seed commit in `blocking-ci.yml`. To rotate it, fetch main
on both machines before updating the seed. The hosted selection job sends
newer Git objects and a fresh shallow clone of RustSec's main branch. Every restore checks the exact candidate SHA before running tests.

On main, selection compares with the most recent completed main push and also
retries domains selected there that failed, were cancelled, or never ran. This
covers changes from replaced pending runs without rerunning successful unrelated
domains. `ci-results-<run-id>` records the original selection and GitHub job
results, including failures. Expired, missing, incompatible or untrusted evidence
selects all product checks. Deletions are included in the diff. A selected job
must succeed; only a job explicitly excluded by selection may be skipped.

Dependency source production and releases have separate repositories and queues:

- [V8](https://github.com/chogng/rusty-v8) owns source validation,
  seven-target archive/binding releases and producer/native consumer verification.
  Ash's required `v8-security.yml` checks the pinned pairs and runtime mitigations.
- [LiveKit Server](https://github.com/chogng/ash-livekit-server) owns upstream
  source/build pins and native binary releases. Ash pins archive hashes for its
  five supported targets and uses prebuilt binaries.

`media.yml` retains real LiveKit room, authority and process integration tests.
It is selected for media changes, not every native-resource helper change.
`livekit-server.yml` independently verifies the locked server and the Ash hosting
capability package on relevant changes, weekly, or by manual dispatch. It neither
publishes dependencies nor blocks unrelated product commits.

Product release jobs accept the reserved `v<product-version>` tag namespace.
Historical dependency releases remain available for old source checkouts; new
dependency releases live in their own repositories. Consumers use immutable tags,
archive sizes/checksums, matching bindings, and verified producer provenance.
