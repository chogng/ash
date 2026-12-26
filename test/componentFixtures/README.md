# Component explorer, screenshots and CSS order scanner

Run from the repository root:

```sh
pnpm component-explorer
pnpm component-explorer:build
pnpm component-explorer:preview
pnpm component-explorer:find ToolCall
pnpm component-explorer:perf
pnpm test:component-fixtures
pnpm test:component-fixtures:unit
pnpm test:component-fixtures:ci
pnpm test:component-fixtures:screenshots
pnpm test:component-fixtures:compare --baseline-ref HEAD
node test/componentFixtures/cssOrderScan.mts
node test/componentFixtures/cssOrderBisect.mts --fixture-id-regex '^shared/SelectAndList/ash-dark$'
```

The explorer command prints a local URL. Stop the server with Ctrl+C after use. For direct Node commands on a fresh checkout, run `pnpm prepare:generated` first.

## Static website and index

The [Pages workflow](../../.github/workflows/pages.yml) rebuilds the [public site](https://chogng.github.io/ash/ui/) on pushes to `main` that touch the component sources, examples, assets or build inputs. A failed build leaves the previous site online. To rebuild manually, run `gh workflow run pages.yml --ref main`. The old `gh-pages` snapshot is no longer used. Only use public sample data in fixtures.

Run `pnpm component-explorer:build` to produce `.build/component-fixtures/site/`. The build uses the repository's Playwright Chromium installation to check the default preview and export `catalog.json`. Run `pnpm component-explorer:preview` to serve that directory on loopback. For an internal site, serve the entire directory at one HTTP(S) origin with its relative paths intact. It contains bundled product code, local sample data and repo-relative paths. The website needs no live workspace, model provider or app server. A fresh build replaces the previous output.

`pnpm component-explorer:find SearchBox` queries the built catalog by name, description, implementation path, example path or control option. For example, `source` points to [SessionsSearchBox](../../src/ash/workbench/contrib/sessions/browser/ui/sessionsSearchBox.ts) and `exampleSource` shows [how to use it](../../src/ash/workbench/test/browser/componentFixtures/controls.fixture.ts). Native HTML examples can omit `source`. Results group themes and prefer light mode unless a themed ID was supplied. Open the relative `preview` URL on the printed server. Rebuild after editing fixtures. In development the browser catalog updates with the source.

## Browse and reproduce a component

The sidebar groups scenarios by purpose, with one entry per scenario across all four themes. Search by component name, fixture ID, description or source path. A full themed ID selects that theme when the matching entry opens. The default page is Button. **Host** defaults to Agent Window, using the production window styles, warm palette, default fonts and desktop selectors. Shared controls uses the base theme for comparison. Neither option starts a full app or reads the user's settings. Direct screenshot fixtures without the preview flag keep the original isolated environment.

- **Foundations** shows registered base colors, font sizes, spacing, corner radii and a selection of product icons.
- **Actions, Forms, Navigation and Display** use production controls. Properties sets their initial options. Changing a property disposes the current control and mounts a fresh instance in the same preview. Typing into a field or toggling a checkbox affects only that instance. Reset restores default properties.
- **Layout, Overlays and Feedback** include a 1,000-row managed list, a real notification, form validation, a dialog and anchored popups.
- **Agent** includes drafts and local attachments, recovery, tool state and groups, a Markdown replay, plan, approval and a unified diff source view. The fixtures use local data. Approving a command does not execute it.
- **Performance** exercises a foreground binding under synthetic background updates.
- **Shared examples and Editor** retain the composed fixtures, including open popups and list navigation.

Theme changes both the explorer and its preview. Width sets the fixture container to 320 or 768 CSS pixels. Default keeps the screenshot harness width, constrained by the preview panel. Copy link preserves scenario, theme, width and non-default properties on the current server. Copy code copies the example with those properties. Examples assume an owning `DisposableStore` named `store`, a host `container` and the referenced imports.

The footer exposes the exact fixture ID. The development server also exposes the source order and controls to reverse and reset it. A static build bundles CSS and has no per-file order diagnostics. The browser console exposes `window.componentExplorer.catalog` with one record per themed fixture, including any declared controls and production source. Screenshot and CSS order commands visit isolated fixtures with default properties.

## Component examples

Follow [Adding fixtures](#adding-fixtures). Choose `definePlayground` for bounded controls and copyable examples, or `defineComponentFixture` for composed interactions. Expose the real source path and describe the keyboard behavior. Use local data and isolated services. Keep the initial frame deterministic. Put listeners, timers and controls in the provided disposal scope.

| Example    | Contract                                                                          | Browser check                                                  |
| ---------- | --------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Button     | `new Button(container, options)` with an accessible label even in icon-only mode  | Change presentation, disable, reset and copy                   |
| SearchBox  | `SessionsSearchBox` with the variant appropriate to its host                      | Search by source, focus, type and switch variants              |
| SessionRow | `SessionListRowRenderer` and `InputBox` composed in a `DomWidget`                 | Select two sessions, attach a file and restore a draft         |
| ToolCall   | `ChatToolProgressSubPart.render(invocation)` with the shared disclosure listeners | Change execution state, expand, collapse and release the group |

The [session example](../../src/ash/workbench/test/browser/componentFixtures/sessionRow.fixture.ts) keeps the model outside the view. The host places the root returned by `createObservable` and transfers focus and selection on replacement. The view owns listeners and subscriptions. The [chat examples](../../src/ash/workbench/test/browser/componentFixtures/chat.fixture.ts) scope nested work to expanded groups and cancel timers on teardown. Browser assertions live in [explorer.spec.ts](playwright/tests/explorer.spec.ts) and [composition.spec.ts](playwright/tests/composition.spec.ts).

## Performance

The website's StreamingLab runs on demand. It changes 32 background observable values and one foreground value over 120 frames. It counts foreground updates and keeps the input editable. Timing varies with display cadence and background tab throttling.

```sh
node test/componentFixtures/performance.mts --source-ref HEAD --out .build/component-fixtures/performance/before.json
node test/componentFixtures/performance.mts --baseline .build/component-fixtures/performance/before.json
```

The CLI starts an isolated local fixture server with the browser transcript and chat composer. One warm-up page precedes three fresh measured pages by default. Each page runs the same 128-chunk prose and mixed Markdown workloads, 128 updates while hidden, 100 history turns with tools and code, and typing during 90 appended messages. A missing final marker, changed code, hidden DOM mutation, lost input or unbounded history fails the run. Raw samples and the median of per-run metrics go under `.build/component-fixtures/performance/`.

The same page then appends 128 text deltas to a visible reply and 128 more while the reader is halfway up the transcript and the reply is unmounted. `visibleAppendMs` and `offscreenAppendMs` sum synchronous processing for 16 batches of eight deltas each. They exclude the waits between frames and deferred Markdown rendering. Each sample records model getter reads, synchronous composer mutation records and presentation listener counts under `stream`. The run checks the reading position, latest text after remount and listener disposal. Record a new baseline when the workload version changes.

Keydown to the second animation frame approximates a rendering opportunity. It cannot establish physical display latency. Mounted history rows include overscan. Heap samples are post-GC JavaScript heap sizes before mounting, during chat and after widget disposal, including retained fixture services and browser caches. They do not measure process memory. This runner excludes Electron startup, Rust, IPC and provider latency.

Compare reports from the same machine, Chromium version, viewport and run count. Use `--source-ref <commit>` to load the production modules from a temporary Git archive. The driver, generated protocol, extensions and installed dependencies stay on the current checkout. Use compatible revisions and run `pnpm prepare:generated` first. Omit the flag to measure the working tree. Keep the machine idle. A positive percentage indicates an increase. Only pass `--max-regression <percent>` with `--baseline` after repeated measurements establish the noise range. Without a threshold the comparison is informational. Inspect the raw samples when the median is near the browser clock resolution.

## Files and entry points

The corresponding VS Code responsibilities live at their original relative paths:

```text
test/componentFixtures/
  component-explorer.json
  component-explorer-attach.json
  component-explorer-diff.json
  blocks-ci-screenshots.md
  baselines/images/
  cssOrderScan.mts
  cssOrderBisect.mts
  cssOrderShared.mts
  playwright/
    playwright.config.ts
    tsconfig.json
    tests/
      cssOrder.spec.ts
      cssOrderShared.test.ts
      screenshotStability.spec.ts
      utils.ts
```

`cssOrderScan.mts` owns multi-fixture scan orchestration. `cssOrderBisect.mts` requires a filter selecting exactly one fixture and owns that command's selection and reporting. Both use the renderer, source mapping, stable capture oracle, adjacent-swap localization, bounded scheduling, and process/server integration in `cssOrderShared.mts`. Playwright specs test these public commands and the actual fixture runtime; Node tests cover the localization algorithm and argument validation.

Ash independently implements the rendering internals with its existing Vite pages and browser runner. The explorer's browser runtime owns stylesheet-node ordering; Node scripts consume its manifest. Screenshot reporting and approval checks live in `build/lib/screenshotDiffReport.ts` and `build/lib/screenshotBlocksCi.ts`. CI lives in `.github/workflows/component-fixtures.yml`, with the existing changed-path selector and required-check fan-in.

## Server configurations

Both commands accept `--config <path>`. The default `component-explorer.json` launches the existing Ash runner's explorer command, resolves its URL from the configured stdout readiness expression, and retains its process tree under the existing `ProcessRun` owner. The command closes its browser and the process owner cleans up its launched server.

`component-explorer-attach.json` connects to an already-running server at port 5123. It launches no server. To use that example unchanged in PowerShell:

```powershell
$env:ASH_COMPONENT_EXPLORER_PORT = '5123'
pnpm component-explorer
```

Run the scan in another terminal with `--config test/componentFixtures/component-explorer-attach.json`. A custom attach configuration needs `server.type: "http"` and `server.url` set to the URL printed by the explorer. A launch configuration additionally needs `server.cmd`, a config-relative `server.cwd`, and `server.wait.stdout`; named capture groups are substituted into `server.url` as `${var:name}`.

To scan a subset:

```sh
node test/componentFixtures/cssOrderScan.mts --fixture-id-regex "SelectAndList" --stylesheet-source-regex "(list|selectbox)\.css$" --time-budget-minutes 2 --concurrency 4 --batch-size 8
```

Arguments use regular expressions without delimiters. The default shared scan budget is three minutes after catalog discovery, with four concurrent pages (allowed range: 1–8). `--batch-size` bounds each scheduled group (default 1000); later groups retain explicit skipped results if the shared budget expires. Each fixture retains one page for all probes. The renderer owns one browser per command. The `:prepared` test script skips generated-asset preparation when those assets already exist.

Commands print the path to `report.md`, alongside `report.json` and component screenshots. These reports include source paths, document positions, content hashes, selected sources, findings, and witness orders. Use `--out <directory>` to select the output location; otherwise a unique directory is created under `.build/desktop/playwright/`.

Browser tests keep their own unique `component-fixtures-*` results directory and HTML report, with the command reports attached. `--list`, `--grep`, and `--repeat-each` on `pnpm test:component-fixtures` use normal Playwright behavior. Fixture filters, source filters, budget, concurrency, and batch size can also be supplied there to select the scan-command test's coverage.

## Local checks before cloud CI

`pnpm test:component-fixtures:ci` prepares generated assets, then runs algorithm/CLI units, screenshot-report and approval units, fixture browser tests, a fresh screenshot capture, and the committed approval check. Once generated assets are ready, `pnpm test:component-fixtures:ci:prepared` runs the same sequence without preparation. Changed approved screenshots and rendering errors fail it. The proposed approval list is saved as `.build/component-fixtures/blocks-ci-updated.md`; it is not approved automatically.

The browser suite checks fresh-browser captures for all fixtures and performs an actual Git-worktree comparison with cleanup. Rasterization may change at most 32 pixels per screenshot by one RGB level (1/255); alpha and dimensions must match exactly. Larger changes fail. Every capture also retains its same-page computed-state and exact PNG repeatability checks. Tests exercise the actual approval command with permitted rounding, visible changes, too many changed pixels, alpha changes, resized images and corrupt baseline files. Format, build/browser type checks, and CI selector tests are separate cheap checks. Full platform builds and hosted Actions artifact integration remain cloud validation.

## Screenshot capture and baseline comparison

```sh
pnpm test:component-fixtures:screenshots
pnpm test:component-fixtures:compare --baseline-ref HEAD --out .build/component-fixtures/comparison
```

Capture writes `.build/component-fixtures/screenshots/current/manifest.json` and content-addressed PNGs. Screenshots include the union of real roots, preserving popup position and overlap. Computed state must remain stable and repeated PNGs must match byte for byte. Manifests record platform, Chromium version, labels, hashes, and errors. Rendering failures and exhausted budgets remain explicit and make screenshot commands fail.

`component-explorer-diff.json` selects sessions through `compare.current` and `compare.baseline`. The baseline sets `source.worktree.ref`, which `--baseline-ref` can override. The runner resolves a commit and creates a detached worktree under `.build/`. Vite loads baseline production modules and CSS from that worktree. Both sides use the current fixtures, installed dependencies and generated inputs such as protocol bindings, localization catalogs and WebAssembly modules. Choose a revision compatible with those inputs.

Comparison requires isolated launched servers; attach-only configs cannot switch production sources. The current session clears the baseline override. Cleanup checks the exact owned worktree path and removes it without `--force`, preserving unexpected edits. Existing user worktrees and both source checkouts are preserved.

Output includes baseline/current manifests, side-by-side images in `report.md`, and changed/added/removed/errored classifications in `report.json`. Environment mismatches and missing or corrupt images fail validation. Visual changes produce review evidence; the committed approval list separately determines CI blocking.

To approve reviewed screenshots on the canonical Windows/Chromium environment:

```sh
pnpm test:component-fixtures:screenshots --update-screenshots
```

This copies reviewed content-addressed PNGs to `test/componentFixtures/baselines/images/` and regenerates `blocks-ci-screenshots.md` from a complete successful capture. The Markdown identifies the approved images and environment; each image must match its SHA-256 filename. Filtered or comparison runs cannot update it. Mark important scenarios with `labels: ['blocks-ci']` in `defineComponentFixture`; all three initial groups are marked. Adding or removing marked fixtures also requires explicit approval. Review the CI artifact before approving changed product rendering.

CI uses the same prepared runner commands on Windows with lockfile-pinned full Chromium in headless mode (`channel: 'chromium'`). High-contrast rounded-border pixels can still vary by 1/255 across identical processes, including full Chromium. Manifests retain the channel and comparisons reject different capture environments. The approval checker verifies the committed PNG checksums, fixture catalog and capture environment, then compares changed images using the bounded RGB allowance above. It never rewrites approval state and rejects other visual changes. It uploads proposed hashes, before/after images, browser diagnostics and reports even on failure, and writes the comparison to the job summary. External screenshot hosting, write tokens, and PR-comment posting are not required. A hosted OS/font image upgrade may change pixels; review its artifact before explicitly approving that change.

## Adding fixtures

The explorer discovers `src/**/*.fixture.ts`. Keep shared workbench fixtures in `src/ash/workbench/test/browser/componentFixtures/`; import helpers from its `fixtureUtils.ts`. Each file default-exports an array of themed fixtures. Use `defineThemedFixtureGroup({ path: 'feature/' }, scenarios)` to expand each scenario into Ash Light, Dark, High Contrast Dark, and High Contrast Light. Fixture IDs must be unique.

```ts
import { Button } from '../../../../base/browser/ui/button/button.js';
import { defaultButtonStyles } from '../../../../platform/theme/browser/defaultStyles.js';
import { defineComponentFixture, defineThemedFixtureGroup } from './fixtureUtils.js';

export default defineThemedFixtureGroup({ path: 'example/' }, {
	Default: defineComponentFixture({
		render: ({ container, disposableStore }) => {
			disposableStore.add(new Button(container, { label: 'Example', ...defaultButtonStyles }));
			return [container];
		},
	}),
});
```

Render the actual production component and register its resources in `disposableStore`. Import its real CSS dependencies. Reproduce required ancestor classes rather than changing selectors just for the fixture. Return connected root elements, including any popup rendered outside the container; those roots and all descendants are sampled. Rendering may return a promise. Finish asynchronous setup before returning. The explorer applies theme tokens through the existing browser theme helper, and the scanner waits for fonts and two animation frames before capture.

Fixtures have separate iframe documents. They share the eagerly discovered fixture modules' CSS, allowing interactions between shared base styles and component styles to be exercised. They do not use shadow DOM, a synthetic copy of the component, or a separate service registration framework. Add domain services only when a real fixture needs them, following the existing test service owners.

### Adding a playground

Use [controls.fixture.ts](../../src/ash/workbench/test/browser/componentFixtures/controls.fixture.ts) as the example for single controls. Declare the public source path, a short description, keyboard behavior and controls in `definePlayground`. A boolean supplies its own default. An array lists allowed strings with the default first. The helper validates URL values before calling `create` in the explorer and the preview. Keep `create` pure and use the same values for the example and the live control. Register resources in `mount` with the provided store. Use `defineComponentFixture` for asynchronous setup or separately sampled popup roots.

## What the scanner verifies

The scanner runs against the Vite development server so each source CSS document has real `data-vite-dev-id` metadata. It moves those existing stylesheet nodes between fixed comment slots; it does not append a second, reparsed copy of a stylesheet. Dynamic theme styles keep their slots. Changes to the source CSS during a scan invalidate the run.

Each fixture is captured in the original order twice, with selected CSS documents reversed, and after restoring the original order. The oracle compares computed styles, generated pseudo-elements, bounds, scroll dimensions, focus/ARIA state, and cropped component screenshots. It ignores only the `background-position` shorthand (its longhands are compared) and RGB deltas of at most 1/255 in at most 32 pixels from repainting; alpha and dimensions remain exact, and raw pixel counts remain in finding diagnostics.

On a difference, binary search follows a path of adjacent stylesheet swaps from the original order to the requested reversal. It keeps endpoints with different rendering verdicts; it does not assume intermediate verdicts are monotonic. The final pair is rendered again for confirmation. Its before/after orders, property differences, and screenshots are retained. A source filter limits the initial reversal; localization may identify an unselected stylesheet crossed by a selected one. An unmapped dynamic stylesheet between the final two sources prevents confirmed source-pair attribution.

Statuses are explicit:

- `clean`: this fixture is stable under the requested reversal and restoration.
- `localized`: a rendering difference has a confirmed adjacent source-pair witness.
- `unlocalized`: a difference was detected, but localization, confirmation, or restoration could not finish reliably.
- `error`: rendering or baseline stability failed before a reliable difference was established.
- `not-scanned`: budget expired or no CSS documents matched the filter.

Rendering errors make either command exit with status 1 after diagnostics are saved. Findings and incomplete coverage remain in the reports and add annotations in the browser tests; this is an exploratory scanner, so findings alone do not fail it. The existing explorer test also gates SelectBox/List geometry, disabled options and keyboard focus across all four themes with List CSS loaded last. Keep other targeted behavioral regressions in the component owner's `.test.ts`, such as the ActionWidget control geometry checks. Bisection without an explicit fixture filter, or with a filter matching several fixtures, fails with an actionable error.

A clean reversal covers only the sampled states. It cannot establish CSS order independence across every permutation, interaction state or production bundle. One confirmed pair does not enumerate every conflict in a fixture.
