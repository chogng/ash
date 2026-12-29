# Code Mode V8 inputs

[`runtime-lock.json`](runtime-lock.json) pins the archive and Rust bindings for each target from [rusty-v8 158.1.0 r2](https://github.com/chogng/rusty-v8/releases/tag/rusty-v8-v158.1.0-r2). The crate remains at `158.1.0` and embeds V8 `15.8.62.23`.

On Apple Silicon, the standalone engine omits WebAssembly and Maglev and keeps Turbolev disabled. TurboFan remains available to Code Mode. UI plugins still run with JIT disabled. Electron's own engine and its WebAssembly support are unchanged.

## Ownership

- [rusty-v8](https://github.com/chogng/rusty-v8#readme) pins upstream sources and toolchains, runs native ABI probes and publishes all seven targets.
- Ash pins and verifies Cargo and Bazel inputs and tests product integration. Ash CI consumes published artifacts without building V8 from source or triggering the producer.
- `crates/v8-runtime` owns process initialization, runtime mitigations and the sandbox allocator. Each host controls permissions, module loading, execution and cancellation.

## Download and build

The Cargo wrapper prepares the selected target's files in `third_party/.cache/v8/ash-release-r2/v<version>/`. Plain Cargo reads the same mirror through `.cargo/config.toml`. The separate mirror prevents reuse of the original release's identically named files. The wrapper verifies SHA-256 before reuse and after download, then atomically replaces corrupt entries. The host links the library statically. Product packages omit the archive and binding files.

Bazel consumes the locked pairs directly. Linux builds weaken shared exception ABI symbols in a derived archive and include compiler-rt builtins on ARM64. The downloaded files retain their published digests. Windows V8 hosts require MSVC pairs and communicate with GNU components over IPC.

```sh
python3 -B -m build.lib.v8 --check
just verify ash-v8-runtime
just verify ash-v8-poc --features sandbox
bazel test //crates/v8-poc:v8-poc-unit-tests --compilation_mode=opt --test_arg=--test-threads=1
```

`--check` validates the crate version, sandbox profile, Cargo lock and Bazel URLs and digests without compiling the engine.

Upstream handles explicit archive, binding and mirror overrides as well as `V8_FROM_SOURCE=1`. Overrides must match the crate version, target and feature set.

## Runtime constraints

All JavaScript hosts must link a sandbox-enabled engine. The release includes the mixed-element `Array.sort` fix. Overrides may lack it, so shared initialization disables Maglev, Turbolev and TurboFan array builtin inlining until all supported inputs contain the fix.

Code Mode runs in a separate `ash-code-mode-host` process. The optional `ash-external-js-ext` host is excluded from default packages. App Server avoids linking V8 directly to prevent conflicts with WebRTC's static dependencies.

Desktop builds for Apple Silicon and Windows x64 can share Electron's `icudtl.dat` with the Code Mode host. The packager checks the platform digest in `macos-desktop-icu.sha256` or `windows-desktop-icu.sha256`. The host verifies the data again before initializing V8. On macOS the host maps the framework resource read-only, using the Electron executable bound to the installation even when the host runs from a separate package directory. Standalone packages keep their own ICU data.

When updating Electron or V8, compare the framework data with the pinned V8 archive and run the shared host's `Intl` and UI plugin tests before updating the digest. On macOS, run the following from the repository root with the installed Electron distribution.

```sh
ASH_V8_EMBEDDED_ICU=1 ASH_V8_ELECTRON_ICU=1 \
ASH_ELECTRON_RUN_AS_NODE_PATH="$PWD/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron" \
just test ash-v8-runtime -p ash-code-mode-host --lib --test session --test ui_plugin_wire
```

## Adopt a release

After the producer verifies all targets and publishes the release, adopt its `runtime-lock.json` and synchronize the archive and binding URLs and digests in `MODULE.bazel`. For a new recipe with the same crate version, change the mirror directory in both `build/lib/v8.py` and `.cargo/config.toml`. For a new crate version, also update `Cargo.toml`, `Cargo.lock` and the Bazel header pin. Run the consumer checks above. Keep previously published assets unchanged.
