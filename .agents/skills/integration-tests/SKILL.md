---
name: integration-tests
description: Run and debug Ash Playwright browser integration tests, including editor, extension client and GPU specs.
---

# Browser integration tests

Use these tests for browser APIs, Workers, iframes, package loading and communication with real hosts. Specs live in `test/integration/browser/`.

## Choose a suite

Run from the repository root.

```bash
pnpm test:browser:integration
pnpm test:editor:browser
```

The first command includes all browser specs. The editor command covers Stanza and its host adapters. For extension clients such as Academy and PDF Viewer, use the full browser command with a file filter. The combined `pnpm test:editor` accepts no filters.

## Run a specific test

```bash
pnpm test:browser:integration webview.integration.spec.ts --grep 'queues'
pnpm test:editor:browser textModel.integration.spec.ts --grep 'syntax' --list
pnpm test:editor:browser gpuText.integration.spec.ts --project=chrome-gpu
```

- Pass the full spec filename when known. With only `--grep`, the runner also builds the Git extension and prepares the backend. A filename lets it skip unrelated preparation.
- Use `--project=chromium` for non-GPU cases. The GPU project requires Google Chrome. Omitting the project includes both when their files match.
- Pass options directly after the script name. Use `--list` to check the selected titles and projects. Zero matches fail.

The regular commands prepare generated inputs and typecheck even with `--list`. Listing stops before the runner builds test pages or starts the server. With current generated inputs, `pnpm test:browser:integration:prepared` skips the initial preparation and still typechecks.

## Debug failures

Use `--debug` for interactive debugging. For an intermittent failure, add `--repeat-each=10 --max-failures=1` to the filtered command.

The runner prints a unique results directory under `.build/desktop/playwright/`. Open `report/index.html` for the failed step and inspect the trace in `results/`. If a new browser context cannot reach the page, check that it inherits the fixture's `baseURL`. The server port changes between runs.

To cancel, interrupt the runner and wait for it to exit. A second interrupt skips the teardown wait.
