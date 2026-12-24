---
name: unit-tests
description: Run Ash TypeScript unit and component tests, select affected files, filter Mocha cases and interpret frontend coverage.
---

# TypeScript unit tests

Run from the repository root with the Node version in `.nvmrc`. Pure and DOM tests use Node or jsdom. Rendered component tests use the repository-pinned Chromium through `test/unit/browser/context.ts`.

| Scope | Command |
| --- | --- |
| Desktop, architecture and extension packages | `pnpm test:unit` |
| Editor and Workbench integrations | `pnpm test:editor:unit` |
| Extension host contracts | `pnpm test:extensions` |
| Extension packages only | `pnpm test:unit --runGlob 'extensions/*/test/**/*.test.js'` |

Use the individual editor command for filters. The combined `pnpm test:editor` accepts none.

## Run specific tests

```bash
pnpm test:unit src/ash/base/test/common/numbers.test.ts --grep 'clamp'
pnpm test:unit --runGlob '**/localizationService.test.js' --plan
```

Choose one file selector per run.

- Pass one or more repository-relative `.ts` or `.js` paths directly or repeat `--run`. Paths start with `src/`, `extensions/` or `test/`.
- Use `--runGlob` for emitted `.js` paths relative to `.build/desktop/test`.
- Use `--affected <base-ref>` for changes since the merge base.

Add `--grep` to match full Mocha titles. Check the exit code, reported titles and final Mocha count. One file can supply all matches in a passing run. If a requested case is missing, run its file alone with the same filter.

`--plan` lists selected files without compiling, matching titles or collecting coverage. It works before the first build.

## Check affected files

```bash
pnpm test:unit --affected HEAD~1 --plan
pnpm test:unit --affected HEAD~1
```

The plan includes tracked and untracked worktree changes. It follows imports, including types, in both the base and current sources. It retains architecture checks and tests with dependencies that imports can miss, such as filesystem reads, rendered pages and computed module loads.

Read the printed reason before launching a large run. Package or toolchain changes, unknown inputs, affected shared preloads and analysis failures can select the full suite. A successful skip means no affected tests ran. Other runs fail if zero tests execute.

Use affected tests for local feedback. Report the selected scope separately from full CI suites, type checks, integration tests and smoke tests.

## Rerun and troubleshoot

- Regular commands prepare inputs and compile incrementally. With generated inputs ready, `pnpm test:unit:prepared` skips preparation and still compiles.
- Reuse `.build/desktop/test` with `pnpm test:unit:no-compile` or `pnpm test:editor:unit:no-compile` only while sources, generated inputs, compiler settings and dependencies are unchanged. If output is stale or source maps are missing, rerun the compiling command.
- Each file runs in a fresh Mocha process. The default worker count is the smaller of four and the available CPU count. Use `--workers 1` for serial execution. The default timeout is 60 seconds per test. Use `--timeout 120000` for two minutes. The runner rejects `.only`.
- For `Unknown translation`, check the source bundle and key, run `pnpm localization:check`, then rerun with preparation.
- To cancel, send Ctrl-C or SIGTERM and wait for the runner to exit. A second interrupt skips the graceful wait.

## Coverage

```bash
pnpm test:unit --coverage
pnpm test:unit src/ash/base/test/common/numbers.test.ts --grep 'clamp' --coverage --coverageFormats json-summary,text-summary
```

The editor and extension host commands also accept `--coverage`. V8 counts Node and Chromium pages opened by `useBrowserTests`. Independent browser contexts and Workers are outside this scope.

Reports include unloaded TypeScript under `src/ash` and `extensions`, excluding tests, fixtures, declarations, dependencies and generated protocol files. Filtering changes which tests run while the report still includes unloaded files. Report the filter alongside line, function and branch percentages.

- The runner prints a new `.build/coverage/frontend-*` directory. For `--coveragePath`, choose a new directory under an existing parent. An affected skip produces no report.
- Check the exit code and both fields in `run.json`. A successful run has `status` set to `passed` and `reportStatus` set to `complete`. Failed tests can produce reports. For missing browser data, check `browserScripts` and the selected fixtures.
- Default outputs include `index.html`, `lcov.info`, full JSON and `coverage-summary.json`. Choose formats with `--coverageFormats` using a comma-separated list of `html`, `lcov`, `lcovonly`, `json`, `json-summary`, `text` or `text-summary`. The JSON summary is always included on successful reporting.

## Test infrastructure

After changing the unit runner, compile tests and run `pnpm test:unit:runner` separately. Selected Mocha runs omit these regressions. Build tools use `pnpm --dir build test` with Node's test runner.
