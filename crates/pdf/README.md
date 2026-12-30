# aspdf native engine

`ash-pdf` defines the shared PDF domain values and the internal worker protocol. The App Server enables the `runtime` feature and owns document snapshots, helper lifetimes, raster caching and cancellation. Only the separate `ash-pdf-worker` executable loads PDFium. The editor owns its draft, undo history and conditional save. Agent tools receive authorized snapshots of saved files.

## Document ownership and resource limits

- Files are limited to 64 MiB. Upload and export chunks are at most 192 KiB. Each session owns a temporary directory for source bytes, rasters and edited snapshots. Closing a session releases them.
- The service keeps at most two PDFium helpers. Reads reuse an open document. Idle helpers can be evicted. If both are busy, the service reports capacity pressure.
- The native cache retains up to two rendered pages per imported session. The reader virtualizes the continuous page list and requests separate previews and tiles when available. Browsing a directory does not start PDFium.
- A connection may hold up to eight documents and 256 MiB of imports. The total limit is sixteen sessions.
- Each successful annotation change replaces the snapshot, invalidates the old cache and releases the helper. A failed, cancelled or timed-out operation can discard its helper and resume from the last committed snapshot.
- A signed or protected PDF returns an annotation restriction and the worker refuses a rewrite. This check detects signature presence. It does not authenticate the signer. Before returning an edit, the worker reopens its staged bytes and checks the page, attachment and target-page annotation counts.

## Find and citations

The optional `pdfSearch` version 1 contract provides `pdf/search`. Send the open document ID, native revision, a fresh operation ID and the search request. Page numbers start at 1. The first cursor is `{"page":1,"offset":0}`. Pass the returned cursor unchanged until `next` is null. The host serializes each batch on its document, checks connection ownership and rejects an obsolete revision. `pdf/cancelRender` interrupts the matching operation. `pdf/close` releases the document. The renderer never sends a file path to this method.

The helper searches up to 32 pages or 128 matches per batch without rasterization. It holds at most 8 MiB of indexed text and source mappings per helper. Most pages keep just the text. A hit reloads the character mapping, which can remain cached for a continuation on the same page. Intermediate search batches may reuse a worker memory check for up to 200 ms. Final batches and page renders always check the retention budget.

Literal search folds layout whitespace, removes discretionary hyphens and rejoins Latin words split at line endings. Regex uses the original page text and the Rust regex syntax. Ranges are half-open UTF-16 offsets into the extracted page text. Results include the snapshot SHA-256, physical page, excerpt, displayed line rectangles, empty pages and explicit truncation markers. Each page is limited to 60,000 native characters. Each match can return up to 16 rectangles from its first 1,024 characters.

The built-in reader uses the current draft. Control or Command plus F opens Find. Enter and F3 move forward, Shift reverses those shortcuts and Escape dismisses Find. A search starts at the reading position and wraps once. The counter follows physical document order. The editor retains up to 10,000 results and reports the limit. It paints up to 256 secondary rectangles on a mounted page plus the active match. Changing the revision clears transient decorations. Search is disabled when the host does not advertise the contract.

The saved-file plugin uses the same worker. A chat destination is `#page=N`, optionally followed by `&sha256=<64 lowercase hex characters>` and then `&rect=L,T,R,B;...`. Each rectangle uses integer millionths of the displayed page measured from the top left. Coordinates require a digest. The editor opens the unfragmented resource, reuses its working copy, and verifies the current digest and stored revision before navigating a versioned link. A draft, external change or stale reference leaves the page unchanged. Search, OCR and ruled table cells share the same navigation path.

Pages with no native text appear in `emptyPages`. A page with 1–120 non-whitespace characters may still contain a scanned body below a heading. When image bounds cover at least 60% of a 16 × 16 grid on the visible crop, the native reader also reports `sparseImage` and search lists that page in `sparseImagePages`. The estimate considers the first 256 top-level objects, counts overlap once and never decodes image pixels for search. It may flag photographs or miss nested images. Neither hint runs OCR or changes the file.

The sparse-page heuristic also checks invisible text objects over the image grid. An invisible layer on the image can already make a short scan searchable. An invisible page number outside that image does not suppress the hint.

## Processing open documents

The optional `pdfTools` version 1 contract exposes `pdf/process` for direct reader actions. The operation is a typed page plan, a paired comparison, a form inventory, a set of form values or a searchable export. Each source is an existing connection-owned document ID and revision. The renderer sends no executable, destination or source path. The App Server resolves the enabled product PDF file server in the current catalog and invokes it on private snapshots. Catalog freshness, cancellation, source revisions, read digests and staged output bytes are checked before accepting a result. A disabled, denied or absent server returns an unavailable result. Reader actions do not grant agent file permissions.

The 0.4.0 package implements these operations for both the reader and agent. Agent reads and writes use file mediation with saved source digests, including paired reads for comparison. The Python file server uses the product PDFium worker and its own release's Node OCR companion through host-provided locations. Only rendered PNGs go to OCR. No processing service is started by opening an ordinary PDF.

The optional `pdfPreparation` version 1 capability adds the PDF 0.5.0 reader actions. Each action takes a single saved source. The service obtains the page count from the native reader, checks that the copy keeps it and matches the operation report to the requested size, pages, regions or cleanup categories. The application and worker use protocol 3 for document information. The worker also accepts the page and search requests from installed file tools using protocol 2. Older hosts hide the new actions. An older or disabled package cannot fulfill them.

- Compression tries the original bytes on each pass. The result can miss the requested size or be identical to the input. Lower image quality requires an explicit choice.
- Cropping changes the visible page box. The preview labels an evenly distributed sample of up to twelve pages. Export checks all selected pages. Hidden content remains recoverable.
- Redaction accepts displayed rectangles. Native search adds a batch only when the entire search completes against the same source. The file server receives the rectangles without the query or text excerpts. It rebuilds every page as an image and checks the decoded pixels inside all requested areas. Review scans and unmarked areas visually. Searchable text, links and document structure are lost.
- Privacy inspection returns structural counts. Cleanup removes selected properties, attachments, actions, links or annotations and checks the resulting counts. Page content and image metadata may still disclose information.

Install or update `ash.pdf@ash` through the signed product source on the updated host. A release installed before the host could record a file runtime publisher pin needs a fresh installation. Permission to use PDFium applies only to the reviewed `pdf` and `pdf-files` managed entry points with the expected process and directory permissions. It grants no editor extension privileges. A user-configured registry, a changed publisher root, an additional server or extra permissions cannot inherit that grant. The companion must come from the same installation and immutable release. Denying an individual tool also disables the corresponding reader action.

Batch calls on the reviewed file server have a nine-minute execution budget. The renderer allows time for queuing and verification. Cancellation uses the operation ID, and discovery and ordinary reader calls keep their normal deadlines. OCR accepts up to 100 distinct physical pages per request. For slower documents, select fewer pages and inspect the confidence and skipped-page report.

An export yields an opaque transient document. The client reads and closes it even on cancellation. The reader opens the verified bytes for review, rechecks the saved revisions after the file dialog and creates a new destination without overwrite. Page edits have their own 100-step undo and redo history. The organizer accepts up to seven open sources and 2,000 pages, leaving room for review under the eight-document connection limit. Clear a comparison or reset the plan to release its extra documents. Source and output sizes are limited to 64 MiB each, with the source budget shared across all inputs.

## Development and validation

The desktop development watcher can build and publish worker-only edits separately. Requests in progress retain their selected runtime. Protocol, manifest and mixed changes follow normal backend preparation.

```sh
just verify ash-pdf --features runtime
just verify ash-pdf-worker
just generate-protocol
just verify ash-app-server-protocol
just verify ash-core-plugins
just verify ash-rmcp-client
just verify ash-mcp
just verify ash-mcp-extension
just verify ash-app-server-runtime
pnpm test:unit src/ash/platform/pdf/test/browser/appServerPdfService.test.ts src/ash/platform/extensionManagement/test/browser/extensionManagementApi.test.ts
pnpm test:browser:integration pdfPreview.integration.spec.ts --project=chromium
pnpm smoketest test/smoke/areas/pdf --workers=1
```

Use `scripts/pdf-stress.py --generate-only` to prepare a corpus. The default includes 1,000 documents, a 1,000-page file and a PDF with a 42 MiB RGB stream. Increase `--documents` for larger runs. The full scenario checks text, annotations, PNG digests and reopening a large edited document. The agent scenario exercises independent documents. The pool scenario switches between eight sessions and checks helper limits and release.

```sh
python3 scripts/pdf-stress.py --binary <pdf_process> --output .build/aspdf-perf/result.json
python3 scripts/pdf-stress.py --binary <pdf_process> --scenario agent --output .build/aspdf-perf/agent.json
python3 scripts/pdf-stress.py --binary <pdf_process> --scenario search --documents 1 --rounds 10 --output .build/aspdf-perf/search.json
python3 scripts/pdf-stress.py --binary <pdf_process> --scenario pool --output .build/aspdf-perf/pool.json
ASPDF_STRESS=1 pnpm test:browser:integration pdfPreview.integration.spec.ts --project=chromium
```

The search scenario starts with page 999 and varies the target across the same 1,000-page snapshot. It checks the digest, continuation, physical page, excerpt, span length and geometry. Timings include the fixture RPC but exclude upload and the UI. On macOS and Linux the script sums process RSS via `ps`. Shared memory can be counted more than once. Browser stress runs collect heap, DOM and listener statistics from an isolated editor and native fixture. The two optional browser workloads use the prepared corpus when available and otherwise generate their samples in a disposable system temporary directory. Use a desktop smoke test for the complete Electron and App Server path.

The ignored `pdf_marketplace_lifecycle_and_approved_writes` test uses a local release source and a scripted model. It exercises the actual package manager, managed servers, file grants, per-write approvals, stale revisions, disablement and uninstall. Build the App Server library tests and run that test binary beside the matching worker with `--ignored` and the interpreter, PDF package and search tool paths described in `crates/app-server/src/tool_composition/pdf_integration_tests.rs`.

For the installed-release browser tests, keep the same environment. Set `ASH_TEST_PDF_READER` to the absolute path of that App Server test binary and `ASH_TEST_PDF_SCAN` to the marketplace fixture `tests/plugins/pdf/scan.pdf`. Run the browser command above with `--workers=1 --grep "PDF tools"`. The test starts the ignored `pdf_marketplace_reader_fixture` in a disposable installation for each installed-release case. These tests drive the real reader, plugin and PDFium through a test transport with an in-memory file service. Without the fixture, only those installed-release cases are skipped.

### Signed desktop round trip

Set `ASH_PDF_DISTRIBUTION` to the signed test distribution directory containing `metadata` and `targets`, `ASH_PDF_TRUSTED_ROOT` to its test root JSON file, and `ASH_TEST_PDF_SCAN` to the two-page scan fixture. Use test signing keys only. Run `pnpm smoketest test/smoke/areas/pdf --workers=1`. The test serves the distribution over local HTTPS and installs 0.5.0 through Discover in a temporary profile. It checks all 19 permissions, saves and reopens compressed and cropped scans, and verifies that text remains searchable after cleanup and disappears after redaction. It also checks OCR, comparison, page assembly, last-page search and a filled form. Without the three distribution and scan settings the signed test is skipped.

Set `ASPDF_STRESS=1` to assemble and recognize 100 pages instead of four. The test cancels the first OCR job after a page has rendered, waits for the temporary snapshot to be released and retries in the same editor.
