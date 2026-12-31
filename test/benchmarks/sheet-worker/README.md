# Sheet worker comparison

Run from the repository root with the workspace Node dependencies, Playwright Chromium, and the pinned Rust compiler with the `wasm32-unknown-unknown` target installed.

```sh
node test/benchmarks/sheet-worker/run.mjs --smoke
node test/benchmarks/sheet-worker/run.mjs --scalars --smoke
node test/benchmarks/sheet-worker/run.mjs --migration --smoke
node test/benchmarks/sheet-worker/run.mjs --patterns --smoke
node test/benchmarks/sheet-worker/run.mjs
mkdir -p output/sheet-worker
node test/benchmarks/sheet-worker/run.mjs --json > output/sheet-worker/production.json
```

The runner prepares the editor's release Wasm module with the workspace build tool. Run `just verify ash-sheet-calc` for the native tests. The smoke run uses 4,097 rows to cross the first 32-bit overflow boundary for Ash wire keys. The full run takes five rounds at 10,000, 50,000 and 100,000 formulas, alternating engine order. Only one calculation worker runs at a time.

## What is measured

The browser loads minified ES modules over a loopback HTTP server with caching disabled. Each trial opens a fresh dedicated worker in the same Chromium page. The [structured-clone test worker](../../../src/ash/sessions/contrib/sheets/test/browser/sheetJsWorker.ts) receives JS updates and encodes the SHW1 packet inside its isolate. It keeps the historical JSON key `js`. Production encodes the request on the main thread and transfers its buffer. Both exercise the same Rust evaluator, worker RPC, `SheetWorkerClient`, edit coalescing and reply decoder. Use a paired snapshot to compare calculation performance across revisions. Each trial checks every returned coordinate and value against the fixture math, with relative tolerance 1e-12. It checks the expected delta size, rejects duplicate keys and samples the published display values. Verification and fixture preparation are outside the timer.

All times are in milliseconds. The JSON includes raw samples and pooled medians.

- `cold` runs from worker creation to the first complete published result, including initial snapshot transfer, module startup, parsing, graph construction and calculation. The page and browser are already running. `ready` measures module readiness from worker creation, which overlaps main-thread preparation.
- Warm totals run from invalidation to publication. They include message delivery, conversion into Wasm memory, the copy out into a transferable buffer, and applying the delta. They exclude model writes, undo history, DOM rendering and paint.
- `main` estimates main-thread elapsed time through message submission plus time from response arrival to publication. It is not a CPU profile. `bytes` measures the numeric reply buffer including its dimension header.

| Fixture                | Operation                                      | Warmups and measured samples per round |
| ---------------------- | ---------------------------------------------- | -------------------------------------- |
| Linear, trig and mixed | Change one independent input                   | 8 + 48                                 |
| Linear, trig and mixed | Change 100 independent inputs                  | 5 + 20                                 |
| Linear, trig and mixed | Rewrite all inputs while keeping expressions   | 2 + 4                                  |
| Linear, trig and mixed | Rewrite every input and expression             | 2 + 4                                  |
| Fan-out                | Change A1, updating B1 and all its descendants | 2 + 5                                  |

Each row contains a numeric A cell and a B formula. The linear fixture starts with `=A1*2`. The trig fixture starts with `=SQRT(A1+2)+SIN(A1)`. The mixed fixture starts with `=ROUND(A1/3,2)+ABS(A1*2)` and exercises the Rust rounding path. On full rewrites the constant changes along with the inputs. The fan-out fixture has `B1=A1*2` and `Bn=An+B1` for subsequent rows.

The `--scalars` suite covers PMT at both fixed and varying rates over 36 periods, both forms of NORM.DIST and the native ROUND plus ABS control. The normal fixtures divide inputs by 10 million to keep changes measurable even in the final update of the largest fixture. The runner checks payments and densities against closed forms and integrates the normal density near zero with an independent series. Further fixtures cover T.DIST, EXPON.DIST, EFFECT, CUMPRINC and SLN. With a baseline, the suite also loads the prior function registry and handlers from the snapshot. Use `--paired` with `--baseline` to compare just the two production workers.

### Financial and statistical migration

Apple M2 Max, Chromium 149, release Wasm, five alternating rounds. The baseline already used Rust for annuities and the normal distribution. Times below are pooled end-to-end medians for 100,000 rows with 20 samples per warm operation. A separate untimed replay confirmed 100,000 catalog calls before and zero after migration for each of the five new fixtures.

| Function              | Input edit before (ms) | Input edit after (ms) | Speedup | Rewrite before (ms) | Rewrite after (ms) |
| --------------------- | ---------------------: | --------------------: | ------: | ------------------: | -----------------: |
| T.DIST                |                  31.62 |                 23.98 |   1.32× |               45.44 |              36.89 |
| EXPON.DIST            |                  26.09 |                 10.88 |   2.40× |               41.50 |              26.18 |
| EFFECT                |                  30.46 |                 13.98 |   2.18× |               43.88 |              26.94 |
| CUMPRINC              |                  65.06 |                 21.41 |   3.04× |               76.71 |              32.66 |
| SLN                   |                  25.05 |                  8.80 |   2.85× |               34.82 |              18.71 |
| PMT, fixed rate       |                   8.02 |                  8.21 |   0.98× |               18.48 |              18.61 |
| NORM.DIST, cumulative |                  10.70 |                 10.53 |   1.02× |               23.94 |              24.09 |

At this stage the worker JS and Wasm together decreased from 812,363 to 799,133 uncompressed bytes. The benchmark page grew from 486,671 to 699,331 bytes because synchronous reads embedded a separate kernel module. The subsequent shared module removed that copy. These are benchmark asset sizes. Production delivery also depends on bundling and compression.

### Shared Wasm module and eager functions

The `--migration --paired` run compares the previous production worker and embedded synchronous kernel with the shared build. The table gives end-to-end medians for 100,000 rows, with 20 samples per warm operation across five alternating rounds on an Apple M2 Max and Chromium 149. The first two time columns measure replacing the input column. Rewrites also change all formulas. PMT was already native. The fixtures use scalar arguments for SUMPRODUCT, a fixed seven-day interval multiplied by a cell value for NETWORKDAYS and numeric strings for VALUE. The separate callback replay saw no catalog calls for the new worker on open or update. These measurements cover the selected inputs only.

| Formula          | Before (ms) | After (ms) | Speedup | Rewrite before (ms) | Rewrite after (ms) |
| ---------------- | ----------: | ---------: | ------: | ------------------: | -----------------: |
| CEILING          |       28.54 |       9.51 |   3.00× |               40.07 |              21.38 |
| QUOTIENT         |       25.54 |       8.71 |   2.93× |               36.42 |              19.09 |
| ATAN             |       27.90 |      11.01 |   2.53× |               39.67 |              23.23 |
| CONVERT          |       86.52 |      24.74 |   3.50× |              141.91 |              79.30 |
| SUMPRODUCT       |       45.24 |      12.82 |   3.53× |               56.37 |              23.76 |
| NETWORKDAYS      |       96.13 |      17.42 |   5.52× |              107.45 |              28.19 |
| TEXTJOIN + VALUE |      187.34 |      36.99 |   5.06× |              241.37 |             102.99 |
| PMT (control)    |        8.48 |       8.27 |   1.02× |               19.49 |              19.10 |

The page bundle shrank by 281.9 KiB. Worker JavaScript shrank by 22.2 KiB. The shared Wasm asset grew by 125.7 KiB. Counting each asset once, the total fell from 1,499,014 to 1,316,311 uncompressed bytes, saving 178.4 KiB. The page fetched the new binary once across 120 worker trials with HTTP caching disabled. The benchmark excludes the separate JS test worker from asset totals.

### Rust parser, URL and pattern functions

The `--patterns --paired` suite runs 10,000 rows over five alternating rounds. The baseline used a shared Wasm module, a JS foreground parser, RE2JS and the browser URL constructor. These end-to-end medians on an Apple M2 Max and Chromium 149 cover 20 warm samples per operation. Each formula builds a string from a changing input. The pattern stays constant across rows. Results use IF or VALUE so every changed row publishes a numeric result. Linear and mixed arithmetic serve as controls.

| Formula      | Input before (ms) | Input after (ms) | Speedup | Rewrite before (ms) | Rewrite after (ms) |
| ------------ | ----------------: | ---------------: | ------: | ------------------: | -----------------: |
| REGEXMATCH   |           101.025 |            8.928 |  11.32× |             106.510 |             16.885 |
| REGEXEXTRACT |            85.940 |           14.442 |   5.95× |              92.620 |             21.207 |
| REGEXREPLACE |            85.483 |            8.620 |   9.92× |              88.457 |             16.220 |
| ISURL        |            16.955 |            6.632 |   2.56× |              23.018 |             13.940 |
| Linear       |             0.890 |            0.850 |   1.05× |               1.300 |              1.268 |
| ROUND + ABS  |             1.095 |            1.120 |   0.98× |               2.325 |              2.297 |

The page fetched the current module once across 30 worker trials with the HTTP cache disabled. A separate 100,000-row replay measured 100,000 registry callbacks per new fixture on open and again on update before migration. Both phases now have zero. The combined uncompressed benchmark assets grew from 1,314,940 to 1,490,019 bytes (171.0 KiB). The new URL and regex libraries increased the shared module size while removing the JS implementations reduced both JS bundles. The sheet-wasm profile uses release optimization for the worksheet and size optimization for its dependencies.

### Rust number formats and dependency size

On an Apple M2 Max with Chromium 149, the expanded `--patterns --paired` suite compared the shared Rust parser plus JS numfmt 4.1.5 with the same worksheet using Rust formatting. The table shows end-to-end input replacement medians in milliseconds over five alternating rounds of 10,000 rows. The fixed and sectioned masks both pass the result through VALUE. The sectioned mask uses `0.00;[Red](0.00)`.

| Formula group        | Before |  After | Speedup |
| -------------------- | -----: | -----: | ------: |
| TEXT fixed           |  3.675 |  3.220 |   1.14× |
| TEXT with sections   | 11.987 |  7.170 |   1.67× |
| VALUE with currency  | 11.120 |  3.193 |   3.48× |
| DATEVALUE month name | 10.805 |  2.835 |   3.81× |
| REGEXMATCH           |  8.887 |  8.980 |   0.99× |
| REGEXEXTRACT         | 14.225 | 14.030 |   1.01× |
| REGEXREPLACE         |  8.665 |  8.595 |   1.01× |
| ISURL                |  6.750 |  6.705 |   1.01× |

A separate 100,000-row replay counted 100,000 JS calls per phase for the sectioned mask, currency and named month fixtures on the previous build. The new module has no JS formula callback. Each version fetched its Wasm once per page with caching disabled. These are benchmark bundles. The page includes the fixture definitions, so compare within one run.

| Benchmark asset (bytes) |    Before |     After |
| ----------------------- | --------: | --------: |
| Page JS                 |   231,324 |   135,165 |
| Worker JS               |   188,405 |    90,368 |
| Shared Wasm             | 1,068,153 | 1,176,809 |
| Total                   | 1,487,882 | 1,402,342 |
| Total, gzip level 9     |   552,008 |   534,710 |

The size experiment used an isolated copy of the crate, locked dependencies, the sheet-wasm profile, and the web bindings with names stripped. Each row below changes just the listed input. The byte counts differ slightly from the workspace build. Link-time optimization and shared code mean the differences are not additive.

| Change from the full feature set       | Wasm bytes |    Delta |
| -------------------------------------- | ---------: | -------: |
| Full module                            |  1,176,361 |        0 |
| Disable regex-automata std             |  1,176,771 |     +410 |
| Disable url std                        |  1,176,880 |     +519 |
| Disable both std features              |  1,177,221 |     +860 |
| Replace url with uriel 1.0.0           |  1,308,608 | +132,247 |
| Drop case folding, categories, scripts |  1,025,844 | −150,517 |
| Remove pattern functions               |    832,229 | −344,132 |
| Remove URL validation                  |    982,061 | −194,300 |

The last three experiments remove supported behavior. The URL crate requires IDNA data for internationalized hosts. The regex engine already disables default features, retaining PikeVM, syntax and the Unicode tables used by the worksheet. Applying opt-level z to all dependencies raised the ISURL input median from 7.010 to 9.585 ms in a separate trial. Applying it only to regex-syntax reduced the original isolated module by 10,346 bytes and kept the hot matching and URL paths at their previous optimization level.

A separate formatter comparison exported one function taking a format code and an f64, returning an optional string. These isolated Wasm sizes include the bindings. They do not predict incremental size in the linked worksheet. The 16 checks use project expectations for fixed-point digits, grouping, quoted units, fractions, scientific notation, sections, percentages, elapsed time and dates including serial 60. These historical counts use the original project expectations. A later check on Windows Excel 16.0 build 17932 returned `1.01` for `TEXT(1.005,"0.00")` and `2:42 PM` for `TEXT(0.6125,"h:mm AM/PM")`. The first expectation was wrong. Correcting it changes the standalone scores below to 15/16, 15/16 and 16/16 respectively. The integrated renderer now rounds in decimal before formatting. All 16 inputs were checked on the same Windows machine. The integrated Wasm output matched 14 verbatim. The two English [Red] masks returned #VALUE! in localized Excel. Using the equivalent local color name gave (123.40) and (1,234.50), matching the integrated renderer.

| Standalone module                           | Wasm bytes | Matching results |
| ------------------------------------------- | ---------: | ---------------: |
| Pass-through control                        |     15,245 |                — |
| ooxml-numfmt 0.2.3 without default features |    155,084 |            16/16 |
| xlcalc-numfmt 0.7.0 with xlcalc-core 0.7.0  |  1,028,153 |            14/16 |
| ssf-rs 0.1.1                                |  1,031,917 |            15/16 |

## Comparing two Wasm revisions

Run the following from the current revision with a separate checkout containing the earlier implementation and prepared bindings. The previous worker must support the same reply format. The temporary directory holds its generated bindings, worker entry point, adapter, main-thread client and packet codec. Each revision gets its own browser bundle so changes at both ends are measured together. The runner serves those assets at a separate URL, rotates the structured-clone worker, previous Wasm and new Wasm through the same cases and verifies equal Wasm reply lengths on each paired sample. Each worker receives requests from its own packet encoder and preloads its own Wasm module.

```sh
(
    set -eu
    prior=/path/to/previous/checkout
    snapshot=$(mktemp -d)
    trap 'rm -r "$snapshot"' EXIT
    trap 'exit 130' INT TERM HUP
    cp "$prior/.build/sheet-calc/web/ash_sheet_calc.js" "$snapshot/"
    cp "$prior/.build/sheet-calc/web/ash_sheet_calc_bg.wasm" "$snapshot/"
    sheets="$prior/src/ash/sessions/contrib/sheets"
    cp "$sheets/browser/sheetWasmWorker.ts" "$sheets/browser/sheetWorkerClient.ts" "$snapshot/"
    cp "$sheets/browser/sheetCalculationWorkerMain.ts" "$sheets/common/sheetPacket.ts" "$snapshot/"
    cp "$sheets/common/sheetFormula.ts" "$sheets/common/workbookModel.ts" "$sheets/common/sheetCells.ts" "$snapshot/"
    cp "$sheets/common/sheetFunctionRuntime.ts" "$snapshot/"
    if test -d "$sheets/common/functions"; then cp -R "$sheets/common/functions" "$snapshot/"; fi
    kernel="$prior/.build/sheet-calc/web/ash_sheet_calc_functions.js"
    if test -f "$kernel"; then cp "$kernel" "$snapshot/"; fi
    # Make former formula dependencies available to the snapshot resolver.
    ln -s "$prior/node_modules" "$snapshot/node_modules"
    cp "$prior/src/ash/sessions/common/delimitedText.ts" "$snapshot/"
    for module in sheetFill sheetTemplates sheetRuntime sheetFormats sheetDependencies; do
        if test -f "$sheets/common/$module.ts"; then cp "$sheets/common/$module.ts" "$snapshot/"; fi
    done
    mkdir -p output/sheet-worker
    node test/benchmarks/sheet-worker/run.mjs --patterns --paired --baseline="$snapshot" --json > output/sheet-worker/patterns.json
    node test/benchmarks/sheet-worker/bridge.mjs --patterns --baseline="$snapshot" > output/sheet-worker/pattern-calls.json
    node test/benchmarks/sheet-worker/run.mjs --migration --paired --baseline="$snapshot" --json > output/sheet-worker/shared-module.json
    node test/benchmarks/sheet-worker/bridge.mjs --migration --baseline="$snapshot" > output/sheet-worker/shared-module-calls.json
    node test/benchmarks/sheet-worker/run.mjs --baseline="$snapshot" --smoke
    node test/benchmarks/sheet-worker/run.mjs --baseline="$snapshot" --json > output/sheet-worker/hot-functions.json
    node test/benchmarks/sheet-worker/run.mjs --scalars --baseline="$snapshot" --json > output/sheet-worker/scalars.json
    node test/benchmarks/sheet-worker/bridge.mjs --baseline="$snapshot" > output/sheet-worker/catalog-calls.json
    node test/benchmarks/sheet-worker/bridge.mjs --scalars --baseline="$snapshot" > output/sheet-worker/scalar-calls.json
)
```

The paired fixtures use the same warmups and sample counts as the linear fixture. They include a linear control, ROUND with ABS, IF with AND and NOT, XLOOKUP and SUMIF. Lookup and conditional-sum formulas use two-row windows of distinct positive inputs. Each formula selects its own row. A neighboring window may be invalidated without returning a changed result. These fixtures measure repeated short calls. Large range scans require separate measurements.

`bridge.mjs` counts validation and evaluation callbacks in separate untimed runs of the Wasm modules. It verifies the output count and checks that the current fixture paths make zero catalog callbacks on both opening and replacing all inputs. Run it without a baseline to check just the current build after preparation.

## Large ranges

Use the same prepared snapshot as above. Run these commands inside the snapshot shell before cleanup.

```sh
node test/benchmarks/sheet-worker/run.mjs --ranges --smoke
node test/benchmarks/sheet-worker/run.mjs --ranges --baseline="$snapshot" --json > output/sheet-worker/large-ranges.json
```

Here `count` measures data rows. The sheet has two columns plus four rows of query inputs and formulas below the data. Each formula references the entire data range. Five rounds rotate the previous and current Wasm workers. Without a baseline the full run measures the current build alone. The standalone smoke test also checks the structured-clone worker at 4,097 rows.

Exact XLOOKUP and VLOOKUP queries target keys near the end of a deterministic permutation. A separate XLOOKUP fixture uses ascending keys. SUMIF, COUNTIFS and SUMIFS query 64 groups with differing frequencies. The plural forms also filter amounts by a lower bound. COUNTIF uses a changing numeric threshold against ascending and permuted amounts.

| Phase  | Edit                                                        | Samples per round |
| ------ | ----------------------------------------------------------- | ----------------- |
| cold   | Open a new worker and publish all four results              | 1                 |
| probe  | Replace one query input with a new key or threshold         | 1 warmup, 3 timed |
| batch  | Replace all four query inputs                               | 1 warmup, 1 timed |
| source | Change or restore one source cell read by all four formulas | 1 warmup, 2 timed |

The source edit creates an earlier duplicate for lookups, removes a matching key for grouped aggregates or changes the last amount for threshold counts. This can break ascending order. Each trial independently scans the source rows outside the timer to verify every published answer and the exact changed coordinates. The runner also checks paired Wasm reply sizes.

## Worker transport and scheduling

With the same snapshot shell, run the following before cleanup.

```sh
node test/benchmarks/sheet-worker/run.mjs --transport --baseline="$snapshot" --json > output/sheet-worker/transport.json
node test/benchmarks/sheet-worker/run.mjs --transport --ranges --baseline="$snapshot" --json > output/sheet-worker/transport-ranges.json
```

Transport mode compares two Wasm workers. The first command covers independent linear formulas and fan-out. It also verifies every published result outside the timer. The second command uses full data ranges. To measure short warm requests it takes 16 probe, 5 batch and 6 source samples per round after 3, 1 and 1 warmups respectively. Both sides must transfer the input and output buffers. Worker hooks collect one duration per request including warmups and return the measurements in one separate message after each trial.

- **submit** includes invalidation, coalescing, packet encoding and the main thread's call to postMessage.
- **worker** spans worker message receipt through the start of reply submission. It includes decoding, calculation, yields and reply preparation.
- **publish** runs from reply receipt through result publication. Reading the retained numeric run to format visible cells happens later.
- **transit** is the residual after subtracting those three durations from the total. It includes browser scheduling, both message deliveries and reply submission. During opening it may include waiting for worker startup. Module preparation overlaps worker script loading and the initial snapshot. The worker interval also includes any remaining wait for the module after receiving the opening message. Timers have finite resolution, so individual residuals can be slightly negative. Each field is summarized independently.

## Full rewrites

Inside the snapshot shell run the following command with a baseline that has the same `sheet.begin` and `packets.encode` entry points.

```sh
node test/benchmarks/sheet-worker/run.mjs --rewrite --baseline="$snapshot" --json > output/sheet-worker/rewrite.json
```

This mode adds timings to the two browser bundles at build time. Each trial opens a new worker, replaces every literal input, rewrites both columns, then edits one input at a time. Per round, input replacement and full rewrite each have two warmups and four measured samples. Single edits have eight warmups and 32 measurements. All returned and published results are checked outside the timer.

The linear and mixed fixtures change the factor while keeping the same references. The shifted fixture alternates between the same row and the next row, including an empty reference beyond the grid. The varied fixture adds the zero-based row modulo 97 to the product. This breaks the shared-column pattern and exercises ordinary parsing.

- `encode` is part of `submit` and measures packet encoding, including column verification.
- `begin` measures the synchronous Wasm call with input copying, decoding, parsing, graph setup and queuing.
- `evaluate` covers the rest of worker time, including evaluation, read-set updates, yields and delta construction. Graph maintenance spans both worker intervals.
- `beforeRequestBytes` and `wasmRequestBytes` are independent medians. Reply sizes must match. The phase medians need not add up to the total median.

To isolate the graph policy, prepare an additional snapshot of the current build in a temporary checkout with only the call to `self.rebuild(reset_graph)` changed to `self.rebuild(reset_graph || std::hint::black_box(true))`. Use that snapshot as the baseline in a separate `--rewrite` run. Compare the paired `worker` medians within this run. Both sides use the same client, encoding and parser. A fresh build without the override must match the current release Wasm bytes. No benchmark switch is shipped with the editor.

## Mixed evaluation and main-thread scanning

Run the following inside the snapshot shell to compare a new client and Wasm build with their previous versions.

```sh
node test/benchmarks/sheet-worker/run.mjs --evaluation --baseline="$snapshot" --json > output/sheet-worker/evaluation.json
```

This extends the four rewrite fixtures with SQRT and SIN, an IF with AND and NOT, and a mixed formula with a varying constant that prevents column sharing. The logical fixture uses positive inputs and always takes the product branch. Each paired sample checks the expected result and the published display value for every returned cell.

Both rewrite modes collect two additional wall-clock measurements. `scan` covers the opening count or edit invalidation, including change listeners and the worker eligibility check. It is included in `submit`. `step` covers the loop of Wasm calculation batches, including dependency updates and any scheduler yields. It is included in `evaluate` and excludes `begin` and result serialization. The hooks are added only to benchmark bundles. Both versions must retain the matching worker entry points for these measurements.

## Template verification and input encoding

With a snapshot from before the encoder changes, run the following inside the snapshot shell.

```sh
node test/benchmarks/sheet-worker/run.mjs --packing --baseline="$snapshot" --json > output/sheet-worker/packing.json
```

This mode runs the same seven families and sampling schedule as `--evaluation`. It requires the two input packets and the two result packets in each pair to match in size. For a client-only comparison, use identical Wasm bytes and save both versions of the main-thread formula scanner, client and encoder.

- `verify` times candidate selection and full-column formula verification in the template detector, including first-row template preparation. The hook stops before integer conversion in both versions. Skipped checks record zero.
- `write` is the rest of `encode` for that sample. It includes numeric validation, allocation, descriptor construction, UTF-8 conversion and any fallback copies.
- `scan` includes identifying ordered columns and counting UTF-16 units during invalidation. `submit` also includes collecting the batch and sending it. Compare `submit` and `total` to account for work outside the encoder.

Each reported field is a median of its own samples. The sum of phase medians can differ from the median of their total.

## Fill and paste

Run inside the snapshot shell with the version immediately preceding the template path.

```sh
node test/benchmarks/sheet-worker/run.mjs --templates --baseline="$snapshot" --json > output/sheet-worker/templates.json
```

The previous fill loop calls the original translator per row. The current bundle calls the editor's block builder. Each version runs its own delimited text parser, model writes, invalidation, packet encoding, worker and result publication. This mode times materialization and the model write, so totals differ in scope from the earlier rewrite comparisons. Browser clipboard I/O, creating the incoming text, preparing the source selection, undo serialization, saving, rendering and correctness checks are excluded.

The linear, mixed and trigonometric fixtures each run five rounds. Each round starts with a cold snapshot, followed by two unmeasured cycles and four measured cycles. Each cycle includes the following operations.

- **fill** copies B1 down the B column. The seed edit settles before timing starts. The expected delta contains every formula except B1.
- **copy** pastes the exact filled column after an intervening overwrite. The copied string and the freshly decoded clipboard input have equal content.
- **paste** parses a new two-column tab-separated string. Both inputs and formulas change. Short positive integers keep all three fixture sizes within the editor's clipboard limit.
- **repeat** pastes a fresh string with the same contents after a reset of both columns. All rows must change again.

The harness compares the resulting raw text with the expected formulas, checks every published value, and requires matching reply sizes. Different request sizes are intentional. `prepare` covers formula generation or clipboard decoding and lookup. `scan` covers the model write and invalidation. `validate` adds full template detection during preparation to detection inside the encoder (`verify`). It excludes ordinary formula translation, text equality checks, and Rust parsing. `submit` includes preparation, model writes, encoding and message submission. The reported medians are independent.

## First external TSV paste

Use a snapshot that already supports SheetPaste and rectangular template packets. Both bundles load their own clipboard, model, template and worker code. Run the following in the snapshot shell before cleanup.

```sh
node test/benchmarks/sheet-worker/run.mjs --tsv --smoke --baseline="$snapshot"
node test/benchmarks/sheet-worker/run.mjs --tsv --baseline="$snapshot" --json > output/sheet-worker/tsv.json
```

Each trial opens an existing two-column sheet in a new Chromium worker. The four fixtures cover linear arithmetic, ROUND with ABS, SQRT with SIN, and formulas with a varying numeric constant that breaks a relative template. Each row contains one integer input and one formula. Five alternating rounds each include two warm-up cycles and four measured cycles. Each cycle performs three operations.

- **paste** reads new plain TSV that differs from the one-entry clipboard cache.
- **repeat** reads an independently decoded string with identical contents.
- **quoted** reads new TSV with each formula enclosed in double quotes.

Between operations the harness replaces both columns with different inputs and formulas, waits for all results, and excludes this reset from the measurement. Raw cells, changed keys, numeric results and published displays are checked outside the timer. Paired input and reply byte counts must agree.

Compare `ingest` to measure clipboard lookup through completed model invalidation, including worker eligibility. It sums `prepare` and `scan` per sample before taking medians. The split moved. Previously `prepare` decoded rows and verified candidate columns. Now it checks field boundaries and shape, and `scan` includes decoding and verification during the model write. In this mode the two parts have no separate verification timer. The older `--templates` verification hook only measures standalone column detection. It cannot time checks inside the write loop.

`submit` includes encoding and the outbound post. `total` ends at result publication. Clipboard I/O, input construction, UI range checks, undo, saving, and painting are outside the timers. The separate `cold` action measures opening the populated sheet and does not paste.

## End-to-end editor paste

This comparison uses the production Sessions renderer in the Chromium integration fixture. It opens a real worksheet, sends a trusted paste shortcut from the browser clipboard, waits for the calculation worker and visible results, and includes automatic save to the browser's IndexedDB file provider. The disconnected host does not measure desktop filesystem latency.

Build the baseline before changing the editor, using the same benchmark driver in both revisions. Keep both bundles in a temporary directory and clean it on exit.

```sh
(
    set -eu
    scratch=$(mktemp -d)
    trap 'rm -r "$scratch"' EXIT
    trap 'exit 130' INT TERM HUP
    driver=test/benchmarks/sheet-worker/editor.mjs
    node "$driver" --build="$scratch/before"
    # Apply the editor changes before the next build.
    node "$driver" --build="$scratch/after"
    node "$driver" --before="$scratch/before" --after="$scratch/after" --smoke --count=100000
    mkdir -p output/sheet-worker
    node "$driver" --before="$scratch/before" --after="$scratch/after" > output/sheet-worker/editor.json
)
```

The fixture starts from one empty cell or a populated two-column worksheet. Each input row contains one integer and a ROUND plus ABS formula. The two versions use separate disposable profiles and alternate the order of execution. After one warm-up, each size and starting state has five measured pastes per version. Every paste uses different text. The benchmark undoes the paste and waits for the original content to be saved before the next trial. The final paste is redone, reopened from storage, and checked at the last row. Raw model rows, saved JSON and every computed value are checked outside timing. A missing Worker publication, untrusted paste or missing IndexedDB write fails the run.

Times are in milliseconds from the paste keydown in the page. Clipboard preparation, application launch, initial worksheet loading and verification are excluded.

- `handler` ends when the paste handler returns. `snapshot` measures history preparation inside it.
- `firstPaint` and `paint` are animation-frame estimates for the new input and the settled visible formula result. The harness observes matching DOM values on one frame and records the following frame. These are proxies for presentation.
- `computed` marks Worker result publication. `renders` counts full viewport renders and `patches` counts attempts to update just the visible numbers. `grid` includes time in both paths.
- `delay` is the observed time between queuing and starting the save. `saveWork` runs from starting the flush to receiving the file revision, including directory checks, serialization, storage, and time waiting for the renderer. `stringify` measures the JSON serialization within it.
- `saved` is the time to the revision acknowledgement. `total` is the later of `paint` and `saved` for each trial. Stages overlap. Aggregate each metric independently.

### Incremental persistence

Build both renderer bundles as above. Add `--persistence` to the comparison command to also paste a single row and a 512-row block into the populated worksheet. Each changed row replaces both its input and its formula. The initial sheets use the legacy JSON format. The first paste converts large drafts to the snapshot format, so inspect `warmups` separately for the migration cost. Subsequent trials alternate the two versions and start from the same cell values. The script checks the persisted rows through the production reader, including the snapshot and edits, before undoing each paste. It also checks that incremental saves and undos write just one small head, then redoes, reloads and checks the last formula in every group.

```sh
node test/benchmarks/sheet-worker/editor.mjs --before="$scratch/before" --after="$scratch/after" --persistence > output/sheet-worker/persistence.json
```

- `scenario` is `row`, `block`, `replace` or `grow`. `count` is the number of formulas in the resulting worksheet. `changed` is the number of pasted rows.
- `writes` lists UTF-8 payload sizes entering the browser file provider, including both files when a new snapshot is published. `bytes` sums them. This excludes database metadata, cleanup and physical storage amplification.
- Compare medians of `paste.total`, `paste.saveWork` and `paste.bytes` per size, scenario and version in `trials`. In the original incremental build small pastes waited for the 150 ms typing debounce and pastes changing at least 1024 cells used a 32 ms delay. The current build schedules a flush after a discrete paste, undo, redo or completed cell edit. Ordinary typing still debounces for 150 ms, with a 1 s timer to prevent starvation. These timers schedule work on the renderer and can be delayed by a busy task. Save acknowledgement is the head revision. Retirement of the previous immutable snapshot can finish later.

The production client splits workbooks with at least 8192 cells into immutable rows and a revision-checked JSON head. The head coalesces changed addresses and includes current workbook metadata. At most a quarter of the original cells, 8192 addresses and 128 Ki UTF-16 code units of changed text are retained as edits. Structural changes, a dense overwrite or crossing a limit produce a fresh snapshot. Verified formula columns can be stored as literal segments and advancing row numbers. Inline files remain readable. The main draft file and its referenced snapshot must be kept together. The first save of a legacy file can preserve shared columns with sparse exceptions in the head. The frozen checkpoint starts collecting further changes before its file write completes. Only successful publication of the head permits reuse. A failed checkpoint generates a new snapshot on retry.

### Reloading a worksheet

Use the same two builds and disposable directory as the editor test. The `--metrics` flag also samples Chromium performance counters before and after each reload or edit.

```sh
node test/benchmarks/sheet-worker/editor.mjs --before="$scratch/before" --after="$scratch/after" --opening --metrics > output/sheet-worker/opening.json
```

The fixture opens the Ash Sessions window, prepares the saved document and then reloads the page before each measured open. By default both versions run once for warm-up and five times for measurement in alternating order. For the final comparison use `--metrics --rounds=7` with both `--persistence` and `--opening` in separate runs. Filter with `--count=100000` and a comma-separated `--scenario` list. Each reload creates a fresh renderer document and worker. Chromium, the file provider and the HTTP cache can be warm. The harness validates every input and displayed result against an independent calculation after recording the timestamps.

- `legacy` loads an inline JSON file. `snapshot` loads the same data from a saved template. `journal` edits A1 to 7 before reopening. `exception` changes B1 to `=A1*5`, including a replacement of the template seed.
- `library` restores one selected workbook alongside five unselected copies of the same size. The original renderer loads the directory and all six workbooks. The direct lookup resolves only the active workbook. Opening Your library still lists all entries.
- `load.paint` measures from page navigation to the frame following correct A1 and B1 values in the settled grid. `load.total` starts at the first sheet lookup, directory request, worker preload or editor initialization, whichever is earliest. Both end at the same frame. Navigation also includes the rest of the application.
- `load.bytes` is the worker input packet size. `restoreTime` ends at the editor's input call, `scanTime` counts the separate eligibility scan and `encodeTime` measures the request encoder. Reusing a validated snapshot can move eligibility work into `decodeTime`. `workerTime` includes the time the renderer spends waiting to publish the result. Subtract `load.wasm.begin` from `load.wasm.finished` to isolate the worker's begin, step and finish interval, including any yields.
- `renderer` includes viewport dimensions, mounted cells and CDP counter differences across reload. On paste and undo, the counter interval runs from just before sending the shortcut until the sample is captured. It excludes fixture construction and the full validation pass. Durations use milliseconds. Worker and renderer timestamps have different time origins. Durations can overlap.

### Desktop file provider

Build each desktop revision separately with its matching Wasm binary. Run the same scenario against both builds. Every invocation creates a disposable Ash profile. Keep each set of logs in the same temporary directory as the editor comparison or capture them as benchmark artifacts.

```sh
pnpm prepare:backend
pnpm build
pnpm scenario:compile
for run in 1 2 3 4 5; do
    GITHUB_SHA=$(git rev-parse HEAD) node test/scenario/out/runScenario.js test/benchmarks/sheet-worker/desktop.cjs > "$scratch/desk-before-$run.log" 2>&1 || exit 1
done
```

Use `desk-after` for the second build. Each `SHEET_RESULT` line records one workbook. The scenario sends a synthetic paste event through the renderer to avoid changing the system clipboard. The Chromium fixture above covers trusted clipboard input. Desktop `growth` includes the file-backed snapshot and revision-checked head. `inputs` records one warm-up followed by five actual key and Enter edits per size. Each edit must change only the head and reuse the same snapshot. `disk` ends when the driver reads back the expected head, `paint` ends at the first observed frame after the result is ready, and `total` takes the later endpoint. Timings include driver overhead. File visibility does not guarantee a hardware flush. `reopen` includes closing and starting the Agent Window, checking the active sheet and waiting for the visible result. The final offscreen formula is checked outside the timer.

### Desktop startup and window reopening

Prepare both desktop builds as above, with the same Electron, generated protocol, extensions, build profile and Wasm. Set `BEFORE` and `AFTER` to their absolute repository roots. The driver defaults to hidden native windows. It alternates the two builds, rotates worksheet sizes and records one warm-up block followed by twelve measured blocks.

Real hide and show checks need a visible desktop on macOS or Windows. Only on a dedicated desktop, explicitly set `SHEET_WINDOW_MODE=inactive` to include the third run with native reuse enabled. This mode displays windows without focusing them. The native visibility smoke tests also require an explicit `ASH_TEST_VISIBLE_WINDOWS=1`. Keep results for the different modes separate.

```sh
(
    set -eu
    scratch=$(mktemp -d)
    trap 'rm -r "$scratch"' EXIT
    trap 'exit 130' INT TERM HUP
    ln -s "$PWD/node_modules" "$scratch/node_modules"
    node_modules/.bin/esbuild test/benchmarks/sheet-worker/startup.mjs --bundle --platform=node \
        --format=esm --packages=external --outfile="$scratch/startup.mjs" \
        --banner:js="import {createRequire as __cr} from 'node:module';const require=__cr(import.meta.url);"
    export SHEET_WINDOW_MODE=${SHEET_WINDOW_MODE:-hidden}
    mkdir -p output/sheet-worker/reuse
    for run in 0 1 2 3 4 5 6 7 8 9 10 11 12; do
        case $((run % 3)) in
            0) set -- 10000 50000 100000 ;;
            1) set -- 50000 100000 10000 ;;
            2) set -- 100000 10000 50000 ;;
        esac
        for count in "$@"; do
            case "$count" in
                10000) offset=0 ;;
                50000) offset=2 ;;
                100000) offset=4 ;;
            esac
            if [ "$SHEET_WINDOW_MODE" = hidden ]; then
                if [ $((run % 2)) = 0 ]; then set -- old rebuild; else set -- rebuild old; fi
            else
                case $(((run + offset) % 6)) in
                    0) set -- old rebuild reuse ;;
                    1) set -- old reuse rebuild ;;
                    2) set -- rebuild old reuse ;;
                    3) set -- rebuild reuse old ;;
                    4) set -- reuse old rebuild ;;
                    5) set -- reuse rebuild old ;;
                esac
            fi
            for side do
                case "$side" in
                    old) root=${BEFORE:?}; reuse=0 ;;
                    rebuild) root=${AFTER:?}; reuse=0 ;;
                    reuse) root=${AFTER:?}; reuse=1 ;;
                esac
                ASH_SMOKE_DESKTOP_DIRECTORY="$root" SHEET_REUSE="$reuse" SHEET_SIZES="$count" SHEET_ROUNDS=5 \
                    node "$scratch/startup.mjs" > "output/sheet-worker/reuse/$SHEET_WINDOW_MODE-$side-$run-$count.log"
            done
        done
    done
)
```

Each `STARTUP_RESULT` covers a fresh disposable profile. The driver launches the IDE with a real backend and opens an Agent window. After the paste, snapshot and edit checks, it closes the native window and clicks the same IDE title bar command in every run. `SHEET_REUSE=0` (default) requires the original page to close and the window ID to change. `SHEET_REUSE=1` requires the original page, native ID and renderer PID to survive hiding and showing. The hidden mode checks that the native window stays off screen and rejects reuse timing. Both paths check the edited input, calculated result, grid layout, settled calculation and correct offscreen last row.

The driver then quits the application and its test daemon, selects Agent window startup in the saved profile and repeats the content checks after a process restart. OS caches remain warm. GPU acceleration is disabled. Keep these samples separate from the hidden, recorded desktop scenario.

- `ide["workbench-ready"]` and `firstWindow` measure IDE startup and the first Agent window opening, both before the paste.
- `reopen` spans the close request through the first animation frame after the expected sheet result. `openOnly` starts just before the title bar action and ends at the same frame. `close` measures the native close call through destruction or hiding. `native.observed` records a closed or hide event, or a hidden state confirmed by polling when no event arrived.
- `restart` spans the second process launch through the result frame. It excludes the preceding quit. Renderer marks on a reused page still refer to the original navigation.
- Times are in milliseconds. Compare medians per size, exclude run zero and edit round −1, and report failed runs separately. Use `SHEET_SIZES=100000 SHEET_ROUNDS=1` for a shorter diagnostic run. Renderer marks use the individual document's time origin.
- To check whether work after startup affects the first paste, compare `SHEET_SIZES=50000 SHEET_IDLE_MS=0` with `SHEET_SIZES=50000 SHEET_IDLE_MS=1500`. The optional pause after focusing A1 precedes TSV preparation and all paste timers. Use the recorded `settleTime` to keep both groups separate.
- To measure the workbench with prepared profiles, set `ASH_DESKTOP_STARTUP_READINESS=1` and `ASH_SMOKE_DESKTOP_DIRECTORY` for each build, then run `pnpm run test:smoke:desktop:no-compile test/smoke/areas/windows/desktop-startup-readiness.spec.ts`. The report includes launch to usable editor or visible history and launch to saved goal. `historyOpenMs` measures the driver click through the saved goal assertion. `historyFrameMs` starts at the renderer click event and ends in the first animation frame with the expected goal text and a laid-out banner. Exclude and report any failed batches, including shutdown errors.

## Scope

The production worker keeps the parsed programs, dependency graph, cached results, spill ownership and pending work in Rust. The JS catalog supplies function names and argument counts at construction. Rust evaluates the supported formulas. Both workers yield between calculation batches. Synchronous reads, volatile functions, fallback behavior and editor rendering are outside this comparison.

`jsBytes` and `wasmBytes` count the entire transferable result buffer. `wasmRequestBytes` is the median input packet size. Each trial checks that the browser transfers that buffer. RPC control fields and initial named ranges and merges travel separately. The JS baseline sends structured input objects, so their serialized size is unavailable. The benchmark reports the combined effects of the engine and protocol changes.

## Windows Excel comparison

Build the current sheet Wasm module first. With the verified Windows SSH alias
`ash-windows-dev` and desktop Excel installed on that host, run from the repository root:

```sh
node test/benchmarks/sheet-worker/excel.mjs --live
node test/benchmarks/sheet-worker/excel.mjs
```

The live run writes only the test fixtures to a new unsaved workbook via
Excel COM, sets Formula2, recalculates, and closes the workbook. It saves
the inputs, Excel version, locale, results and spill ranges in
`output/sheet-worker/excel-reference.json`. The second command replays the same
inputs against the current Wasm build and rejects stale fixtures.
Both write `output/sheet-worker/excel-comparison.json` and exit nonzero on
differences. Review unknown names and rejected expressions separately.
The first section has one case per registered function. The remaining cases
cover selected boundaries for every name. This is sample coverage, not an
exhaustive specification of Excel behavior.

Numbers use an absolute tolerance of 1e-10 plus 1e-9 times the magnitude of
the reference value. Text, errors and booleans must match exactly. Random
values are checked against their bounds and volatile dates against each
machine's clock. Each array occupies a six-row block. The comparison checks
spill size and each expected cell in row-major order.
