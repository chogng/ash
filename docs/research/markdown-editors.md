# Markdown editor comparison

The November 13–14, 2026 investigation compared how desktop editors turn
formatted input into source edits. The observations below apply to the
inspected builds and offline samples. The [Workbench editor](../../src/ash/workbench/contrib/markdown/README.md#arkdown)
and [Rust core](../../crates/arkdown/README.md) describe Ash's implementation.

## What the comparisons established

- **VS Code.** The experimental `MarkdownEditorProvider` in
  `extensions/markdown-language-features/src/preview/markdownEditorProvider.ts`
  hosted `@vscode/markdown-editor` through `CustomTextEditorProvider`.
  The inspected package described rendered inactive blocks and editable source
  in the active block. The host applied incremental edits to `TextDocument`
  and owned save, dirty state and undo.
- **ChatGPT Desktop 26.1106.51428.** Under `webview/assets/async/`,
  `844065.cf19319287.js` contained Markdown view switching, drafts and save
  callbacks. `739301.37a39f26d6.js` and `156997.9727518d80.js` contained
  ProseMirror code. These files left the engine used by each surface unresolved.
- **Claude Code.** `web/components/chat/MarkdownContent.tsx` used
  `react-markdown` and `remark-gfm` to display chat messages. The chat
  renderer and composer provided no evidence about document editing.
- **Claude Desktop.** The inspected build shipped a separate Clarkdown
  editor. The probes below covered its bindings and UI. The investigation
  did not trace every Docs iframe to that editor or establish its default
  mode across accounts.

## Clarkdown in Claude Desktop

The main frontend in Claude Desktop 5.11492.2 was in
`Contents/Resources/ion-dist.asar`. The following names are relative to
`assets/v1/` in that archive. The editor UI, bindings and WASM in 5.11492.5
matched the earlier build byte for byte.

| Asset                                            | Observation                                                                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `shared-6-Cb4RZD1A.js`                           | Tracked working documents, hashes and export formats, including recognition of `.clark` and `.cd`.                                     |
| `c86bf9d9f-COuYNoN4.js`, `c8e31bf58-COho4Kng.js` | Called `set_source()` and `render_html()` for drafts and HTML export.                                                                  |
| `c18f7ee13-C74vft_X.js`                          | Loaded the editor and WASM bindings on demand.                                                                                         |
| `c4517f799-DhULzHGF.js`                          | Registered `<clarkdown-editor>`. It mapped selection, IME, deletion and formatting in a scrolling Shadow DOM view to source positions. |
| `c2abd4ebb-suZcxVhm.js`                          | Exposed source, splice, operations, history, update exchange and tracked external changes.                                             |
| `c35955a62-DsUXHNAG.wasm`                        | Reported engine and editor version `0.1.872`.                                                                                          |

### Offline probes

The probes ran without a Claude account or collaboration service.

- **Structure.** Heading conversion, task list conversion and `InsertRow`
  supported undo. Tab in the last cell invoked `InsertRow`. Task checkboxes
  rendered disabled. Ten candidate operation names yielded no dedicated
  toggle. The binding rejected `DeleteRow` as unknown despite a matching
  error string in the binary. Neither result rules out a different API.
- **Incremental parsing.** In 11 cases, source, intermediate representation
  and HTML matched a fresh parse. Edits to Chinese text, emphasis, paragraphs,
  lists, table cells and code bodies could avoid a full parse, including a
  roughly 30 KB paragraph. Removing a closing fence, changing a reference
  definition or replacing the document triggered a full parse.
- **Rendering.** The UI generated full HTML and replaced a half-open range of
  top-level blocks. Editing the third of five blocks returned `1..4` in the
  new tree, including both neighbors. These are block indexes. Clarkdown
  `splice` uses UTF-8 byte offsets. The Ash host uses UTF-16 offsets.
- **Collaboration.** Two replicas converged after concurrent inserts at the
  same position. Replaying an update was idempotent. Local undo preserved
  the remote insertion, and exchanging undo and redo updates converged.
  The probes did not test hosted room access or reconnect.
- **Attribution.** In 5.11492.5, `with_author`, `authored_chunks` and
  `lookup_author` retained client IDs, kinds, names and text through a merge.
  Observed kinds included `human` and `agent:claude`. A literal search of
  4,792 JavaScript files found the author queries only in the bindings.
  Range decorations, CSS highlights and `ckd-span-hover` / `ckd-span-click`
  events did not establish authenticated authorship, comment threads or a
  review workflow.

### Rust dependency evidence

The recorded SHA-256 of `c35955a62-DsUXHNAG.wasm` was
`be9e406c42334b8870488e7e765e2e9df890638700993c042712610349441db9`.
Embedded Cargo registry paths identified these versions. They cannot establish
the full dependency graph, enabled features or direct dependencies.

| Package                                                                                       | Version | Relevant public capability         |
| --------------------------------------------------------------------------------------------- | ------- | ---------------------------------- |
| [pulldown-cmark](https://docs.rs/pulldown-cmark/0.13.4/pulldown_cmark/struct.OffsetIter.html) | 0.13.4  | Markdown parsing and source ranges |
| [yrs](https://docs.rs/yrs/latest/yrs/)                                                        | 0.26.0  | Yjs updates and selective undo     |
| [unicode-segmentation](https://docs.rs/unicode-segmentation/latest/unicode_segmentation/)     | 1.13.3  | Grapheme and word boundaries       |
| `serde_json`                                                                                  | 1.0.150 | JSON serialization                 |
| [wasm-bindgen](https://rustwasm.github.io/docs/wasm-bindgen/)                                 | 0.2.123 | JavaScript bindings                |

Other observed paths included `arc-swap 1.9.1`, `base64 0.22.1`,
`console_error_panic_hook 0.1.7`, `event-listener 5.4.1`, `itoa 1.0.18` and
`smallvec 1.15.2`. Internal paths named `clarkdown-ir`, `clarkdown-syntax`,
`clarkdown-editor`, `clarkdown-collab`, `clarkdown-import-html`,
`clarkdown-export-html`, `clarkdown-theme` and `clarkdown-wasm`.
The inspected [Open Claude UI revision](https://github.com/Caho1/open-claude-ui/tree/be395eb4b783cad3148fd9a4ef7641a3d198dd52)
described Clarkdown APIs but supplied neither the engine nor its WASM.

### Evidence on the original host

The investigation recorded the following files under
`.build/arkdown/clarkdown-confirm/` on the original machine. They are local
artifacts outside the repository.

| Probe                            | Output                                   |
| -------------------------------- | ---------------------------------------- |
| `structure-confirm.mjs`          | `structure-results.json`                 |
| `compiler-incremental-probe.mjs` | `compiler-incremental-observations.json` |
| `collab-probe.mjs`               | `collab-results.json`                    |

The static analysis bundle `rea-evidence.json` covered the selected UI and
binding files. Its parent evidence ID was
`ev_a2b0851b12363338804c13b0b07e1945891e228c549eca0f076be385bc7de34f`.
The follow-up attribution record was
`ev_e754b76970085c744b9fde9677e815b0b1f9c6d2e0aedaf03a291f28907b3fae`.

## Implications for Ash

Ash keeps Markdown source and undo in the host model. The browser can apply
edits locally through WASM without a round trip for each keystroke. The native
library can run the same operations on independent documents. Using one
writable model per session prevents two hosts from overwriting each other's
edits. The [Docs working copy](../../src/ash/sessions/contrib/docs/README.md#editing-and-saving)
handles Word package preservation separately because a Markdown projection
cannot represent every Word part.
