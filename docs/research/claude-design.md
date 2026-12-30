# Claude Design and design systems in Ash

Research snapshot • 2026-12-29 • Claude Desktop for macOS 20.3155.2

## Which system is being reproduced?

Three independent layers share the word “design”. A user can change a brand without changing the application theme. A canvas can render an old brand after the publisher has changed it.

| Layer | Claude owner | Ash owner |
| --- | --- | --- |
| Application UI | CDS theme, density, controls, editor chrome | Shared controls and the Agent Window theme |
| Reusable visual identity | A design system with its own identity, files, versions and selection policy | Canvas variables, styles, components and versioned libraries |
| Work in progress | Design artifact with live artboards, local copies of chosen systems, selection and conversation | Design workspace, canvas working copy and Sessions conversation |

The highest-value port connects rows two and three. Start from a system, see the actual colors and type before committing, create editable layers, switch modes, then review a source update without losing local changes. Keep the existing blank start and the option to work offline.

The [official Design overview](https://support.claude.com/en/articles/14604416-get-started-with-claude-design) describes the current artifact workflow. The [design system guide](https://support.claude.com/en/articles/14604397-set-up-your-design-system-in-claude-design) distinguishes chat-based brand authoring, code synchronization, organization policy and migration from the standalone product, which closed on December 14, 2026. These pages describe the service. The following traces describe the installed build. A bundled feature can be disabled or served differently.

## Evidence and reproducibility

The source available locally is shipped JavaScript, CSS, manifests and authoring references. Neither archive contains a source map in its member inventory. No signed-in requests, modifications to Claude, execution of bundled code or server inspection were involved. All offsets below are approximate zero-based JavaScript string offsets (UTF-16) inside the named member. Markdown line numbers start at one. Search by field or symbol after a version change.

| Archive under `/Applications/Claude.app/Contents/Resources/` | SHA-256 | REA parent evidence |
| --- | --- | --- |
| `app.asar` | `c63e605efc07bcad9005eb2955c349b549c135723430d428fa67de703a26ed7d` | `ev_0e9be8ff66a9eadeb80cc57891922ca05d9af2015b2eaf0ee3aec0473ee47668` |
| `ion-dist.asar` | `b5ec899b6e4161a6bf2644dafe7bb4376c30405cdd351f3e803d05c5c94ed6b4` | `ev_7697d7bbe674e123a19a01e45a7cfd00e26a647d694ea061aa5571c25f89bec1` |

REA analyzed a selection of the Design manifest and runtime helpers (four JavaScript files parsed, one skipped) and six renderer chunks. Nine unpacked native companion entries disagreed with the first archive's integrity metadata. Those entries were excluded from the conclusions. The traces below also use direct reads of the packed members, including the large editor, local worker and renderer bundles outside those selections. The IDs identify the analysis runs. Reproduction uses the archive digests and anchors, independent of retained tool state.

To verify the traces, use Electron's ASAR reader to list the members of each archive, read the indicated member as UTF-8 and locate a symbol with `indexOf`. The bundled skill is a ZIP member. It can be inspected in memory. The app and renderer use separate packaging. No extracted vendor code, fonts, images or component bundles are needed in Ash.

## From source material to an installed system

1. **Authoring.** The local ZIP `resources/bundled-skills/draft-design-system.skill` contains `draft-design-system/SKILL.md` lines 8–50, `design-system-guide.md`, and the `example` and `seazar` samples. The draft workflow assembles a folder. Publication is a separate step. A README explains usage. A token manifest describes colors, text and measurements. Optional fonts, assets, component code, declarations and preview files give the agent more context. A hand-authored stylesheet can coexist with the manifest.
2. **Installation.** In `ion-dist.asar/assets/v1/`, `c71860c77-xHJZaFZL.js` leads to `c816543ac-BqLE43pH.js` around 11673–14750. The local settings panel offers folder import, replacement, search, personal default, organization opt-out and removal. Organization entries have different actions. In `app.asar/.vite/build/`, `index.chunk-mb6viu8p.js` around 3290 exposes the bridge. `index.chunk-on99x6ad.js` around 6733, 8180 and 13020 handles confirmation, validation and worker dispatch.
3. **Storage.** In the same build directory, `frame-local-worker/frameLocalWorker.js` around 339819 and 352020 reserves the `design_system` kind separately from normal artifact types. Around 350295 the worker generates a missing or previously generated CSS sheet while keeping a custom one. Around 361050–363300 a successful import creates a UUID or an updated version under the existing identity. Content lives under `project/`. The observed local folder limits are 1,024 files, 20 MiB per file and 256 MiB total. The source directory is not a live dependency.
4. **Default.** Worker `P8` around 541294 implements `list_design_systems`. A valid personal default wins. Otherwise an organization default may apply unless explicitly suppressed. The chosen default sorts first, then title and ID. A missing preference and an explicit opt-out have different effects.
5. **Session selection.** In renderer `shared-21-CkGOC4Kb.js` around 18141, 23000 and 28450, recents are scoped to account and organization. Applicable picker flows distinguish automatic selection, explicit IDs and an empty array for an explicit decline. Multi-select and an optimistic update with rollback appear around 93300–96580. Local `index.chunk-jldeqd7n.js` around 568404 validates session picks. Around 445150–447635 the main agent receives the selection context. Missing IDs are handled separately from an intentional decline.
6. **Hosted variant.** Renderer `d85219419082a3e0883cb5a3a037ff9359ef8a029e3d8a1d-B6yD8V2W.js` around 15745, 20214, 31500 and 34710 implements an organization query, brand and code entry paths, prompt context and personal default mutation. `frame-shell-chrome-8cI_nLCB.js` around 32409 handles organization defaults and pins. Hosted addresses and local bare IDs have different validation. Client calls do not establish server authorization, extraction quality or storage transactions.

## Manifest, renderer and component contract

The local token parser is in the worker near `Q7` at 595060. CSS generation is near 607600–610220. The Design renderer below has its own bounded reader.

| Input | Meaning | Important behavior |
| --- | --- | --- |
| `color.themes[]` | Ordered IDs and display names | First theme supplies fallback values. Missing themes default to light. |
| `color.tokens[]` | Name, value and optional usage | Values may be literals, per-theme maps or references in braces. A legacy group representation also exists. A DTCG object tree needs conversion. |
| `type.fonts`, `type.families`, `type.groups[].styles` | Font files, named stacks and named styles | Groups can select a family. Styles carry size, line height, weight and tracking. A CSS stack cannot guarantee that the font is installed. |
| `spacing`, `radius`, `shadow`, extra families | Lists of named measurements or effects | The same CSS custom property namespace is shared across families. Names must be unique. |
| `components/` | Bundles, declarations, documentation and previews | A preview and an executable component have different lifecycles. The editor can use declarations to expose typed properties. |

In `app.asar/resources/frame/types/design/artifact-type/app.js`, look near 1700547, 1705969, 1721097, 1728370 and 1731765. Observed budgets include 1,048,576 JS characters per token file, 8 themes, 600 colors, 12 families, 12 groups, 80 styles, 60 entries per other family, 16 alias hops in the picker and 65,536 characters of fallback CSS. The generated fallback uses the first eligible definition for a name. These are build-specific limits. They do not define Ash's file format.

The editor can display swatches from JSON while a board loads stylesheets and components. They can disagree when an author maintains a separate stylesheet. The board runtime supplies React 18. It loads supporting scripts, CSS and component dependencies in order. `x-import` uses a component exposed by the bundle. `dc-import` embeds a sibling board. The prop editor looks up declarations by namespace and falls back to existing values (app.js around 4866496–4882334). Ash should treat uploaded JSON as data. Executable dependencies would require a separate isolated runtime, lifecycle, offline asset resolver and export policy.

## From selection to an editable artifact

All relative Design references below start under `app.asar/resources/frame/types/design/`.

| Stage | Observation | Reproduction anchor |
| --- | --- | --- |
| Bootstrap | Sibling `design.artifact.json` declares key `design`, contract 0.2.47, custom comment anchors, rooms, assets, data rules and flags. The HTML host leads into the editor. | Manifest lines 2–48, `index.html` lines 13–41 |
| Persistence | `project/canvas.json` v3 holds pages, board records keyed by path, order, notes, attachments and design system references. Individual `.dc.html` files hold editable artboards. Sections group by geometry. | `SKILL.md` lines 35–40, `artifact-type/reference/sections.md` |
| Install | Copy dependencies to `project/ds/<namespace>/` and add a record with title, namespace, artifact, version and copied time. The index and files travel together. Versions can be null. Up to four systems are installed. Refresh is explicit. | `artifact-type/reference/design-system-components.md` lines 7–68 and 84–137, `app.js` 36277–40000 |
| First board | Derive surface, text, muted text, accent, on-accent and type roles. Show up to four usable previews and Plain. Fall back to sizes if no system yields a theme. Create and fit a board. | `app.js` 5766940, 5769740, 5772648, 5775740 |
| Editing | The board template and optional logic support conditional content, repetition, props and imports. A draft maps DOM elements by template identity and removes editor-only markers when serializing. | `artifact-type/reference/format.md` lines 10–99 and 112–206, `dc-runtime.js` 143387, 183997, 212705, 232237, `app.js` 3159544 |
| Agent context | Canvas or focused view, page, visible boards, selected elements, text range, edits and errors are distinct. A selection can identify a file, template element and child path. | `artifact-type/reference/view-state.md` lines 12–158, `app.js` 1087439 |
| Theme change | The flagged theme tool chooses a playing board, selected boards or the page. It uses contextual roles, contrast and an undo group. It checks the base before committing a modified template. | `app.js` 962080, 4813313, 5465712, 5655490, `theme.js` 18870, 38920, 87180 |
| Collaboration | Index records merge by namespace. The client can defer a change, patch the live board or rebuild dependencies. A conflicting local version may survive alongside the remote one. | `app.js` 1290059, 4039592, 5601050–5602150 |
| Delivery | Play, comments, direct editing, code and export are separate surfaces. Authoring references describe PNG, PDF, HTML and ZIP. Export, photo tools and theme code load independently. | `artifact-type/reference/what-people-can-do.md` lines 7–29, `app.js` 1555020, `export.js` |

The local worker around 520000, 526042 and 528709 resolves a system for read access, provides token metadata and supports file copies with a base version. A canvas revision changes the copy. It does not write through to the original. Slides also holds per-namespace records in its own v4 index (`resources/frame/types/slides/artifact-type/app.js` around 508591 and 1641535).

## Claude's own UI

The renderer stylesheet `assets/v1/c6a992d55-9KJAE0A4.css` uses CDS semantic roles. The values here assume 16 px per rem and a scale of one. Density and user preferences can change them.

| Anchor | Client behavior | Ash counterpart |
| --- | --- | --- |
| 259236–260440 | 8 px radius, 14 px composer radius, 32 px controls, 22 px nested controls, 20 px icons. Padding steps 6/8/12/16/24 and gaps 8/12/16/28/40 px. | [Size tokens](../../src/ash/platform/theme/common/sizes/baseSizes.ts) and host-specific sizing |
| 264294, 275300–276200 | Sans for controls, serif voice, separate code typography. Weight axes and line heights vary by role. | [Shared styling ownership](../ui-styling-ownership.md) |
| 265196–274153, 285862–290665 | Neutral palette, semantic surfaces, neutral primary fill and distinct foreground roles. Dark mode reassigns surfaces and text. | [Agent Window appearance](../../.agents/skills/agent-window-design/SKILL.md) |
| 359884–363118 | Local density scopes override control height, padding, radius and line height as a group. | Scoped component options and variants |

The Design editor's `artifact-type/app.css` derives its canvas from the page and neutral tokens. The bundled `reference/brand-colors.md` and `brand-typography.md` describe artwork. Applying those brand examples globally would conflate the document and the editor.

## Ash implementation

Start with the [Design systems walkthrough](../../src/ash/sessions/contrib/design/README.md#design-systems) and the original [Harbor example](../../examples/design-systems/Harbor/README.md). The implementation shares a data model across Design and Slides. The Agent Window's appearance remains independent of the selected brand.

### A profile owns the reusable source

The [settings form](../../src/ash/sessions/contrib/design/browser/designSystemSettings.ts) supports search, inspection, personal default, editing the name and notes, replacement, ZIP export and removal. Folder and ZIP imports read `tokens.json` and an optional `README.md`. A single manifest works too. The [review dialog](../../src/ash/sessions/contrib/design/browser/designSystemReview.ts) shows real canvas samples, resolved values and the raw manifest before manual imports or agent proposals can write to the profile. Export includes the full manifest and approved usage notes. It omits profile state, grants and document snapshots.

The [profile service](../../src/ash/sessions/contrib/canvasEditor/browser/designSystemService.ts) saves a versioned `design-systems.json` under the active profile. The file contains the sources and an optional default ID. Writes are serialized locally and compare the file revision on disk. An item also checks the version the user reviewed. A saved system has an opaque UUID, an immutable content digest and a URI under `ash-design-system:`. A rename or replacement keeps the UUID. A direct document import instead uses the source URI as its identity. Reordering doesn't invalidate existing bindings.

The [token adapter](../../src/ash/sessions/contrib/canvasEditor/common/model/canvasDesignTokens.ts) converts the v1 subset into native variables, text styles and themed effect styles. It preserves usage notes, semantic color aliases, measurements and the first-theme fallback. The [resource model](../../src/ash/sessions/contrib/canvasEditor/common/model/canvasResources.ts) validates references and resolves document, parent and layer modes. Theme changes can affect a shadow stack as well as colors and sizes.

### A conversation chooses what to share

The [composer](../../src/ash/sessions/contrib/chat/browser/designSystemComposer.ts) offers automatic selection, an explicit opt-out and up to four explicit IDs. The [context service](../../src/ash/sessions/contrib/canvasEditor/browser/designSystemContext.ts) records the choice for a draft or thread and captures immutable copies at submission. A missing explicit choice fails closed. The request carries a transient grant, scoped to the session, thread, artifact kind and first calling turn. The grant cannot enumerate the personal library. Existing documents use enabled copies in the document, even after a profile change.

The [extraction command](../../src/ash/sessions/contrib/design/browser/designSystemExtraction.ts) prepares a separate, unsent Design draft with the selected sources and an explicit opt-out. Native attachments follow the standard local file and folder access path. The browser supplies text snapshots. The [authoring guide](../../crates/skills/assets/ash-design-systems/SKILL.md) uses the existing built-in skill loader. The chat model resolves the enabled built-in revision and respects explicit skill selection.

The [application tools](../../crates/ext/app-tools/src/tools/artifacts.rs) advertise operations according to the artifact intent. The existing [app server bridge](../../crates/app-server/src/server/request_processors/app_tools.rs) checks tool membership. A [renderer service](../../src/ash/sessions/contrib/design/browser/designSystemTools.ts) resolves the caller and owns review and paged access.

| Operation | Contract |
| --- | --- |
| `draft_design_system` | Design chat only. Validate the serialized v1 manifest, reported relative source labels and guidance. The user can rename, save or decline. Saving makes the reviewed version available in the same turn. A pending creation thread also retains its choice. The proposal itself creates no artwork. |
| `list_design_systems` | Design or Slides chat. Start at offset zero and follow `nextOffset`. Return at most 40 definitions from one system per page. Opaque IDs explain the bindings in a canvas read. File paths, disabled libraries and unselected profile items stay out of the result. |
| `create_artifact` | The [canvas provider](../../src/ash/sessions/contrib/canvasEditor/browser/canvasDrafts.ts) installs the captured versions and applies the initial edits before saving. |
| `read_bound_artifact` and `edit_bound_canvas` | Read the current revision and native object IDs. [Canvas edits](../../src/ash/sessions/contrib/canvasEditor/common/commands/canvasEdits.ts) support `bindDesign` by system ID and exact definition names. Invalid targets or stale revisions reject the batch. Literal field changes can detach individual bindings. |

### The document owns its installed version

The [start picker](../../src/ash/sessions/contrib/design/browser/designStartPicker.ts) shows up to four usable previews and keeps blank sizes available. [Frame generation](../../src/ash/sessions/contrib/design/common/designSystemFrame.ts) supplies the same editable artwork to the preview and insertion. [Resource commands](../../src/ash/sessions/contrib/canvasEditor/common/commands/resourceCommands.ts) install the snapshot and first frame in one undoable edit. The [properties pane](../../src/ash/sessions/contrib/canvasEditor/browser/properties/resourcePropertiesWidget.ts) installs systems in existing documents. The [working copy](../../src/ash/sessions/contrib/canvasEditor/browser/canvasWorkingCopy.ts) can stage a newer version for explicit acceptance. Opening a saved document resolves its existing resources offline.

For an Ash-managed Design, [Build with Agent](../../src/ash/sessions/contrib/design/browser/designWorkspace.ts) uses the existing canvas conversation path, including selection information. Standalone files supply resolved artwork through a draft HTML attachment. HTML has no automatic reverse mapping to native layers.

### Verification and limits

Both bundled Claude sample manifests were read in memory and passed through import, frame creation, serialization and parsing together. Example yielded 2 themes and 19 variables. Seazar yielded 3 themes and 31 variables. Each produced 5 text styles and 3 shadow styles. This exercise used only the manifests. No third-party assets were added to Ash.

[Model tests](../../src/ash/sessions/contrib/design/test/common/designSystemFrame.test.ts) cover aliases, modes, invalid input, themed shadows and undo. [Working copy tests](../../src/ash/sessions/test/browser/canvasEditorWidget.test.ts) cover import, stale writers, offline snapshots, grants and revision checks. [Browser tests](../../src/ash/sessions/contrib/design/test/browser/designWorkspace.test.ts) use a disconnected model fixture to exercise review, rejection, selection and the bundled authoring example through creation and a theme edit. They do not measure live provider behavior or extraction quality on arbitrary repositories.

Ash implements personal profile management and native canvas editing. Organization defaults, account sync, live code sync, executable third-party component bundles and custom font installation remain outside this implementation. The personal library is capped at 32 MiB. A manual manifest supports up to 1,048,576 characters. An agent manifest is limited to 512 KiB. Guidance supports 16,384 characters and each usage note supports 1,024. A selected folder authorizes inspection through the normal attachment rules. Source labels in a proposal are reported by the agent and do not prove file provenance.

Claude's server behavior, runtime feature flags, model instructions and cross-device conflict semantics remain unverified.
