# Folding index

The editor owns text, language configuration, requests and collapse state. This crate has no dependency on a parser, a language server or a renderer. The browser loads one Wasm module and frees each index on configuration reset or editor disposal.

## Boundary

- Physical lines are zero-based. Both endpoints of a fold are inclusive. The header stays visible.
- Each input word holds indentation in the low 30 bits. Bit 30 marks a region start and bit 31 marks a region end. All ones means blank. The browser evaluates language regexes and expands tabs before transferring the changed window.
- `replace` receives a start, a count to remove in the old revision and replacement words in the new revision. The returned words contain a prefix length, a removal count, a signed suffix shift encoded as a 32-bit word and zero or more start/end pairs to splice between the prefix and suffix. An empty buffer indicates invalid coordinates. Identical line facts return three zeros.
- The index tracks marker positions and disjoint outer pairs. A local edit between zero-indent lines in a marker-free run can be scanned inside a larger region. If line counts or marker positions change, the index rebuilds pairs from the sparse marker list and expands the scan window until both old and new boundaries are safe. An unmatched marker becoming paired can still invalidate the whole document. Truncation keeps the lowest indentation first, breaking ties by document order.
- `merge_ranges` accepts pairs in provider priority order. It filters invalid, duplicate and crossing intervals and limits by nesting depth. The response starts with the count before truncation. When provider results change, the browser passes the reconstructed lists to this function. Identical snapshots reuse the previous normalized ranges.

## Provider updates

The TypeScript service keeps an accepted snapshot per model and provider. Providers can return a replacement window and a uniform shift for the remaining suffix. The splice start counts ranges from zero. Provider lines are one-based. Invalid splices trigger a full request. A superseded response cannot advance the snapshot. Providers without the optional edits method continue to supply full results.

Tree-sitter compares source facts before projecting the changed window. The older syntax adapter compares projected ranges. The App Server keeps one result per open document and connection. The client sends the last accepted result ID, and missing or stale IDs receive a complete result. The language server still answers a standard full folding request. Only the App Server to renderer response uses the splice.

## Verification

Run from the Ash root with a trusted VS Code checkout at `../vscode`. The reference used during development was `251e150aa72`.

```sh
just verify ash-folding
pnpm test:editor:unit src/ash/editor/contrib/folding/test/browser/*.test.ts
node scripts/folding-baseline.mjs
node scripts/folding-browser-baseline.mjs
just test ash-folding --release --lib compare_compact_and_tree_indexes -- --ignored --nocapture
```

The Node comparison executes upstream indentation and syntax fixtures using Ash's text model. It checks manual conflicts and state recovery, then compares 31 timed iterations after 10 warmups. Update timing excludes the text transaction. Wasm heap capacity includes the allocator and can remain high after instances are freed.

The Chromium comparison builds both standalone editors in memory. It runs Fold All and Unfold All on plain text with 25 lines per block. It checks the second line, the last header and document contents. Each median uses 17 iterations after four warmups. State timing ends when the editor reports the expected visible ranges. Frame timing includes the next animation frame callback. Frame scheduling varies with load and refresh rate.

The native benchmark compares a sorted vector with a maximum-end segment tree on the same 6,000 ranges. It measures index construction from known spans, containing-range queries and endpoint changes. It reports backing storage bytes, excluding allocator overhead. This workload favors the vector. Queries through long runs of completed siblings can favor a tree.


## Desktop workbenches

Run on macOS with Playwright and installed VS Code. Set `VSCODE_EXECUTABLE` to select another executable.

```sh
pnpm prepare:backend
pnpm build
pnpm scenario:compile
export GITHUB_SHA=$(git rev-parse HEAD)
node test/scenario/out/runScenario.js scripts/folding-desktop.cjs
node test/scenario/out/runFoldingBenchmark.js
```

The first pass records Ash video and trace. The second launches Ash with the App Server and installed VS Code in sequence with isolated profiles, active windows and no recording. Both use the same generated files and keyboard chords. The benchmark logs raw samples, viewport and editor dimensions. Each median uses 17 samples after three warmups. DOM timing runs from the second keydown timestamp until the second rendered line changes. Frame timing ends at the next animation frame callback. Neither measures display presentation or cold provider latency. Use the recorded run for correctness only.
