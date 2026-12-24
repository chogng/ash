---
name: smoke-tests
description: Run, write and debug Ash Electron and browser smoke tests, including App Server scenarios and CI failures.
---

# Smoke tests

Smoke tests drive a complete Ash application. Use them for startup, native windows, persistence across restarts and end-to-end user flows.

## Choose a target

Run from the repository root. Choose UI for frontend behavior and App Server when the scenario needs a real backend. Choose Electron for native desktop behavior.

| Target | Prepare and run | Reuse current preparation |
| --- | --- | --- |
| Electron UI | `pnpm test:smoke:ui` | `pnpm test:smoke:ui:no-compile` |
| Electron with App Server | `pnpm smoketest` | `pnpm smoketest-no-compile` |
| Browser UI | `pnpm test:smoke:browser` | `pnpm test:smoke:browser:no-compile` |
| Browser with App Server | `pnpm test:smoke:browser:full` | `pnpm test:smoke:browser:full:no-compile` |

For local browser UI iteration, `pnpm test:smoke:browser:dev` starts the development server instead of serving a production build. Use the built target to reproduce CI.

Regular commands prepare the target even with `--list`. Reuse preparation for another filter while the inputs are current. If frontend preparation reports missing or stale protocol contracts, run `pnpm protocol:generate` or supply a matching `ASH_PROTOCOL_PACKAGE`. UI projects do not need a running App Server.

## Select a scenario

Pass file and title filters directly after the command. These examples select different tests in the same file.

```bash
pnpm test:smoke:ui:no-compile test/smoke/areas/windows/home.spec.ts --grep 'UI startup' --list
pnpm smoketest test/smoke/areas/windows/home.spec.ts --grep 'Desktop development startup'
```

Use `--list` to check the project and titles before running. Zero matches fail. If a known test is missing, check its target and platform tags before widening the filter. Use `--debug` for interactive debugging. The runner rejects `--ui`.

## Write or move a scenario

Use the fixtures in `test/automation/test.ts`. Place the spec under `test/smoke/areas/`.

- Untagged scenarios are eligible for every target that includes the file. Limit a scenario to supported targets with `@electron-ui`, `@electron-app-server`, `@browser-ui` or `@browser-app-server`. Platform tags are `@darwin`, `@linux` and `@win32`.
- Reuse `workbench.settingsEditor` and `workbench.openAgentsWindow(target.kind)`. For restoration, use `workbench.reopenAgentsWindow(application, page)`. It reloads the browser page or reopens the Electron window with the same profile.
- For native menu assertions, pass the real UI action to `captureElectronMenu` from `test/automation/menus.ts`.

## Diagnose a CI failure

Find the first failing action, target and platform in the job log. Download the matching artifact by its exact name. Set `RUN_ID` to the GitHub Actions run ID and `LOG_DIR` to a fresh system temporary directory. For a Windows Electron failure, run

```bash
gh run download "$RUN_ID" -n frontend-electron-windows-latest -D "$LOG_DIR"
```

The artifact contains the contents of `.build/desktop/playwright/`. Check `report/index.html` when available and look for `trace.zip` under `test-results/` for failures that reached the Workbench fixture. Save local diagnostics before rerunning because smoke runs share output paths. Clean up the temporary directory after inspection, including on failure or interruption.

To reproduce an intermittent failure after preparation, repeat the selected case and stop at the first failure.

```bash
pnpm smoketest-no-compile test/smoke/areas/windows/home.spec.ts --grep 'Desktop development startup' --repeat-each=20 --max-failures=1
```

If reproduction requires a fresh runner each time, loop the filtered command without `--repeat-each`. For CI-only failures, temporarily change only the failing job in `.github/workflows/frontend.yml`. Keep its preparation, platform and artifact upload. Stop on the first nonzero exit. Restore the original command and timeout before merging.

## Stop a run

Keep the runner session handle. Send Ctrl-C or SIGTERM to the runner and allow up to 45 seconds for graceful teardown. A second interrupt skips the wait. Wait for exit and check for surviving test-owned processes. Closing the orchestration session alone can leave Electron or managed backends running. Never kill unrelated Ash instances by executable name.

## Validate runner changes

`pnpm test:smoke:runner` checks selection and cancellation with subprocesses. After Desktop, Web and backend preparation, `pnpm test:smoke:runner:product` checks teardown with real applications and managed backends. Signal-based checks skip on Windows.
