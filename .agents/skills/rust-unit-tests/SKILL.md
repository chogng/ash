---
name: rust-unit-tests
description: Run and troubleshoot Ash Rust unit tests by package, target or test name and interpret LLVM coverage.
---

# Rust unit tests

Run `just test` from the repository root so Ash prepares the package's build inputs. Use the package name from `Cargo.toml`.

## Choose packages and targets

```bash
just test ash-ansi-escape --lib
just test ash-ansi-escape -p ash-utils-string --lib
```

The first package is positional. Add `-p <package>` for each additional package.

- `--lib` runs library unit tests. Use `--bins` for all binaries or `--bin <name>` for one. Without a target filter, Cargo can also run integration tests and doctests.
- The wrapper defaults to `ci-test`. When reproducing a failure, match the original `--profile`, `--features`, `--no-default-features` and `--target` settings. Cross-compiled tests need a compatible runner.
- Use `--no-run` to check compilation only. It does not exercise any test.

## Find and rerun a test

```bash
just test ash-ansi-escape --lib expands_tabs
just test ash-ansi-escape --lib -- --list
just test ash-ansi-escape --lib -- --exact tests::expands_tabs_for_prefixed_transcript_output
```

A name filter matches substrings. Put Cargo options before `--` and libtest options after it. For `--exact`, copy the full module path from the list.

Check each requested target's result and the matching test names. A filter can exit successfully with zero matches. An ignored test requires an explicit `--ignored` run.

## Diagnose failures

```bash
just test ash-ansi-escape --lib expands_tabs -- --nocapture --test-threads=1
```

Start with the failing target and the first panic or assertion. Use `--nocapture` to stream output or `--show-output` to include captured output from passing tests. For suspected shared-state failures, compare the original run with `--test-threads=1`. This serializes tests within each binary. Cargo's `-j` controls build jobs.

## Coverage

Install the coverage tools for the pinned toolchain.

```bash
cargo install cargo-llvm-cov --version 0.9.1 --locked
rustup component add llvm-tools-preview
```

```bash
just coverage-rust --package ash-ansi-escape
just coverage-rust --package ash-ansi-escape -- expands_tabs
just coverage-rust
```

Repeat `--package` for multiple packages or omit it for the root workspace. Coverage runs library and binary unit tests with the `ci-test` profile. Pass build settings before `--` and libtest filters after it. Reports can include instrumented workspace dependencies. Integration tests, doctests and separate workspaces are excluded.

Each run uses a fresh build target under `.build/coverage/rust-*` to isolate instrumented artifacts. Expect a rebuild even after a normal test pass. For `--coveragePath`, choose a new directory under an existing parent.

## Read the report

- Check the command exit code and `run.json`. Coverage requires `status` of `passed` and a positive `executedTests` count. The coverage wrapper fails on zero execution even when libtest exits successfully.
- If a report exists after a failure, inspect `tests.log` and `testExitCode`. A nonzero `reportExitCode` identifies a report generation failure.
- Open `html/index.html` for source details. Use `lcov.info` for LCOV consumers and `coverage.json` for LLVM data.
- Report the tested packages, filters, features and platform. Stable Rust branch coverage is unavailable. Keep LLVM regions and frontend statements separate and report each suite's percentages independently.
