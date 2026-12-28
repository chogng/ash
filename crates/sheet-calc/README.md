# Sheet calculation

The editor creates a dedicated calculation worker for each active grid. A sheet open or restore command starts an empty worker alongside the file lookup. An unused worker expires after 30 seconds. The renderer shares the immutable streaming compilation promise across workers and clears it on failure. Each worker receives its own instance and retains its own worksheet data. If compilation or module delivery fails, the worker loads the Wasm itself. The worker creates a `Worksheet` for each opening snapshot. It accepts one update at a time. The client coalesces edits while an update is in flight and stages superseded results until the newest reply arrives.

Rust parses each edited formula once. It caches the program, the last evaluated value or error, the published value and the ranges read during evaluation. Lazy branches replace their own reverse edges when the chosen input changes. Point edges and tiled ranges handle small edits. A summed-area table tests overlapping dependencies during dense edits. Every full rewrite invalidates the range cache and queues all formulas, retaining published values for the delta. When the dimensions and formula positions stay fixed, scalar formulas compare their new reads with the previous ones and update changed edges. A resize, a change of formula positions, a spill footprint, a new array anchor or a point or tile with over 64 readers triggers a rebuild. Changing the reference layout in a majority of shared columns also favors a rebuild. This decision compares the incoming programs with the first row before replacement and ignores changes to constants and operators. Resetting crowded lists bounds the cost of removing old edges when many readers switch targets.

On opening, the snapshot reader checks that stored formula segments match the current tokenizer. It counts formulas and checks clock and random calls as it expands rows and applies the saved edits. A change in dimensions, text formatting or uncertain volatility sends the affected sheet through the regular eligibility scan. Legacy rows share the verified columns from this scan with the encoder and the next checkpoint. The main thread defers local spill discovery and queue construction. Worker-owned edits check volatility only at changed coordinates. Short arithmetic expressions skip the volatility pattern if they contain no opening parenthesis. Longer formulas go directly to the full boundary check. Local reads, a pending count after edits or fallback to local evaluation build the local queues from current inputs.

The worker calls `begin`, runs `step` in batches of 256 and calls `finish` after the array and scalar queues settle. After a 12 ms slice it yields to the browser task scheduler when available, with a timer fallback. Array output coordinates have separate ownership from stored cells. Releasing a spill invalidates its readers and may unblock another anchor. Dimensions include virtual outputs.

The host provides a snapshot of the existing calculation allowlist at worksheet creation. Each line contains the function name, minimum arity and maximum arity, separated by commas. An empty maximum means variadic. Rust checks names and argument counts without a JS callback during parsing.

The evaluator handles operators, references, LET, lazy conditionals, error predicates and streaming aggregates. The eager functions in `src/functions` cover numeric operations, text, dates, lookups, logical tests and conditional aggregates. They return `Some(Ok(value))` for a native result and `Some(Err(error))` for a formula error. `None` delegates to the JS catalog inside the same worker using the already evaluated arguments. This covers other functions and parameter forms such as locale-sensitive approximate text lookups, free-form date strings, unusual numeric coercions and unsupported formatting patterns. The catalog still unwraps tuple-like function results to the first scalar, including UNIQUE.

Synchronous foreground reads and local fallback still use the JS evaluator. Sheets that depend on the clock, random numbers or a custom input reader stay local so all reads observe the same values in a revision.

## Shared numeric evaluation

Shared columns retain the parsed expression. When all operations are supported, the compiler also emits a postfix sequence with resolved instructions for scalar point reads, numeric literals, arithmetic, ABS, SQRT, SIN and the ROUND family. Rounding uses the same decimal boundary checks as ordinary calls. A program can use up to 16 stack slots. Deeper stacks and expression chains of depth 128 or more use the ordinary evaluator.

The numeric path only reads ready physical numbers during top-level evaluation without spills. It records each resolved read for the regular dependency update. A pending formula, text, error, exceptional argument or unsupported conversion abandons the attempt. The evaluator clears tentative reads before running the original expression, which retains lazy branches, cycle detection and host fallback. Ordinary eager calls with at most two arguments use stack storage.

## Shared ranges

Lookup and conditional aggregate calls can share flat, row-major snapshots of direct ranges with at least 256 physical cells, including named ranges. Each access still records a dependency and consumes the ordinary read budget. Dirty formulas, errors, virtual cells and spills use ordered cell reads. The worksheet retains at most 16 snapshots covering at most 524,288 cells in total, evicting the oldest first. A host fallback restores the original two-dimensional shape without re-evaluating the arguments.

Ascending numeric ranges use binary bounds for exact matches and single-condition counts. Repeated exact probes on other ranges build a hash index of ordered cell positions. The function checks candidate values using its own comparison rules. This preserves first and last matches, case sensitivity and accumulation order. Eligible conditional aggregates use an equality condition to narrow the rows before testing the remaining conditions. Unsorted numeric thresholds use a linear scan.

Small literal edits update cached values and move affected positions between buckets. Edits also reset the ordering check. Indirectly invalidated formulas and incoming spill footprints evict intersecting snapshots. A rebuild or a batch of at least 64 edits or one eighth of the worksheet clears the cache.

## SHW1 protocol

All integers are little-endian u32 and all numbers are little-endian f64. Text uses UTF-8 byte lengths. Fields may be unaligned. Each transaction transfers one owned ArrayBuffer in each direction. The opening message pairs the packet with names and merges. Later requests and all successful replies carry the buffer directly over the dedicated worker port. Only one transaction can be pending. A transport failure or invalid reply retires that worker and the grid falls back to local calculation. Wasm bindings copy input into linear memory and copy the result out before transfer.

| Request field                      | Meaning                                                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Magic, kind                        | 0x31574853 and one of the seven forms below                                                                |
| Rows, columns                      | Physical grid dimensions after the update                                                                  |
| Top, left, block width, cell count | Zero-based rectangle in row-major order. Sparse edits ignore the rectangle                                 |
| Kind 1                             | Whole sheet of length-prefixed strings                                                                     |
| Kind 2                             | Rectangle of length-prefixed strings                                                                       |
| Kind 3                             | Pairs of row-major offset and length-prefixed string                                                       |
| Kind 4                             | Rectangle of finite numbers                                                                                |
| Kind 5                             | Whole sheet with a column descriptor and payload per column, followed by ordinary cells in row-major order |
| Kind 6                             | Rectangular update with the same descriptors, limited to the block width and height                        |
| Kind 7                             | Whole sheet with kind 5 descriptors, sorted formula replacements, then ordinary cells                      |

For kinds 5, 6 and 7, descriptor zero reserves the column for ordinary cells. Descriptor `0x80000000` carries one unsigned u32 per row. Other descriptors carry one UTF-8 formula including the initial equals sign. The lower 31 bits give the byte length. With the high bit set, every A1 reference in the parsed program shifts down by the zero-based row index within the block. The shared program retains the block origin so later incremental reads apply the same displacement. With it clear, every cell uses the same program without shifting references. The evaluator records reads at the resolved coordinates for each owner.

Kind 7 preserves the original seed even when a user edits the first row. After the column descriptors and their payloads comes a u32 replacement count. Each replacement contains the row-major u32 offset and a length-prefixed UTF-8 cell value. Offsets must increase strictly and refer to a shared formula column. The decoder substitutes the actual cell while building the graph, so a replaced formula never contributes stale dependencies. The next ordinary incremental update still uses kinds 2, 3, 4 or 6.

The encoder considers sharing for at least 256 rows with no text overrides or named ranges. Exact repeats may include quoted text. For new relative formulas it checks every row against the first and permits only the advancing decimal row indices of A1 references in an ASCII subset. It falls back per column on a mismatch. Each shared column is parsed once per transaction. Ordinary edits can later replace individual members.

For worker-owned edits the volatility scan also checks for consecutive full-height columns in row-major order. It counts UTF-16 units for the initial allocation. With unchanged dimensions and formats, a single ordered batch can read directly from the worksheet until synchronous encoding finishes. The column view stays on the main thread. Reordered coordinates use the rectangle checks, while duplicates, holes and coalesced batches use sparse edits.

The encoder compares fixed formula segments and checks each advancing reference. It validates unsigned integers while writing them into the destination. On failure the descriptor switches to zero and later payloads overwrite the tentative bytes. Only ordinary columns enter the row-major string loop. ASCII prefixes are written directly and the remaining UTF-8 text uses `encodeInto` with up to three bytes per remaining UTF-16 unit. The worker receives the same descriptor layout for a full or partial rectangle.

A fill translates each seed to the first destination and checks that the final reference positions remain valid. Supported columns then materialize rows from fixed text and decimal row offsets. Other copies keep the ordinary translator. Large external TSV pastes preflight field offsets and dimensions before checking the destination. A single row-major loop then decodes fields, checks template candidates and volatility, and updates the model. Rectangular cached pastes reuse consumed field offsets for changed positions. Ragged rows need separate storage because padding can advance the output ahead of the input. The worker can skip a second volatility scan when the block is known to have no volatile calls and none were previously tracked. A single editor entry can reuse a filled block copied at the same model revision and bounds, or the most recently decoded large paste. Any text difference requires fresh parsing. A dense model change can include unchanged seeds, but coalescing, isolated edits or format changes revoke the direct block path. Text overrides and names still preclude shared programs. Only certified formula columns can reuse the first row's volatility check.

The high bit of a string length forces literal text, including values beginning with an equals sign. The grid limit is 262,144 cells. Indexes use the current column count, so editor keys greater than 32 bits round-trip without truncation.

| Reply field                | Meaning                                |
| -------------------------- | -------------------------------------- |
| Magic, kind, height, width | Dimensions include spills              |
| Kind 1                     | First offset, stride, then numbers     |
| Kind 2                     | Pairs of row-major offset and number   |
| Kind 3                     | Offset, value tag and optional payload |

A mixed offset with the high bit set carries the spill row in the low bits, followed by a separate column. This permits withdrawals outside newly shrunken virtual dimensions. Tags 0 through 4 mean removal, blank, false, true and number. A tag with the high bit set carries the UTF-8 length in its low bits. Only changed results are emitted. The client can retain one numeric run of at least 256 results in its transferred buffer. It reads visible values on demand and stores sparse overrides separately. A replacement with identical start, stride, length and row pitch swaps the buffer. Other layouts and superseded replies use the ordinary delta path.

Run `just verify ash-sheet-calc` for the native tests. The [browser benchmark](../../test/benchmarks/sheet-worker/README.md) compares the shipping worker to the previous JS implementation.
