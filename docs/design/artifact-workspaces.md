# Artifact workspaces

This proposal describes how a single creative project could reuse a brief, brand and media across a poster, deck, website and film. The scenarios below are acceptance criteria. The [artifact implementation guide](../../src/ash/sessions/contrib/artifact/README.md) lists the editors and behavior available today. [Research notes](../research/artifact-editors.md) record the product comparisons behind the proposal.

## Workspace layout

Each editor should present the work first and expose tools that apply to its current content. The [Sessions layout contract](../../src/ash/sessions/LAYOUT.md#artifacts-conversation-and-editor-composition) owns the window grid, navigation, focus and visibility. The Chat sidebar remains available. Tool views open on demand.

| Workspace  | SidebarPart tools             | EditorPart                                    | AuxiliaryBarPart                                 | SessionsPart                                     |
| ---------- | ----------------------------- | --------------------------------------------- | ------------------------------------------------ | ------------------------------------------------ |
| Design     | Layers, components and assets | Artwork, prototype connections and playback   | Appearance, layout, interactions and transitions | Discuss a design or revise a selection           |
| Whiteboard | Pages, regions and templates  | Board, notes and connections                  | Object settings when needed                      | Organize an area or selected ideas               |
| Slides     | Slide list and templates      | Current slide, speaker notes and presentation | Properties and animations                        | Revise the outline, selected slides or full deck |
| Motion     | Scene navigation where needed | Film preview, storyboard and timeline         | Scene and layer settings                         | Discuss a shot or time range                     |

A prompt for a single change can sit beside its target. Ongoing conversation belongs in `SessionsPart`. The thread retains drafts, attachments and execution state. The editor retains the document, edits and save state. Switching workspaces, collapsing chat or starting playback should preserve both. Notes, content tables and running previews remain part of their editor. The bottom panel remains available for tools such as the terminal and build output.

Direct editing should remain available for text, geometry, properties and timing. A request for generated content should show its scope before submission, including the selected objects, image region or time range. Commands and states need keyboard access, localized labels, accessibility help and a textual view of complex content. An unavailable capability should have no active entry point.

## Shared content and identity

A project should be able to group several independently editable outputs. A poster and a banner might place the same product photo with different crops. A film can use that photo as a reference. Changing one crop should leave all other placements intact.

- Give documents, outputs, objects, assets and asset versions distinct stable identities. Qualify a cross-document reference with its document ID. Paths, windows, projects and threads can change independently. Moving a package preserves the document identity. Saving an independent copy creates a new identity.
- Order roots and children explicitly. Each object belongs to one output and one position in an acyclic containment tree. Copies get fresh object identities. A frame defines a delivery area with local coordinates and clipping. Scaling all artwork remains a separate operation.
- Let an object reference a shared style or use local values. An edit to a brand definition should update all references in one undoable operation. A local override should affect only the chosen placement.
- Keep asset originals and immutable versions in [Assets](../../src/ash/sessions/contrib/assets/README.md). Store the exact version and normalized crop for each placement. Identical bytes can share storage while retaining distinct provenance. Updating a catalog item should offer an explicit choice of placements to update.
- Prepare the bytes before committing an import. Cancellation or failure must leave the object tree and history unchanged. An adopted result must remain available after archiving a thread, removing a catalog entry or moving a portable package. Cleanup must account for undo, backups, saved files and running jobs.

[Canvas documents](../../src/ash/sessions/contrib/canvas/README.md) already define object and media semantics. The [engine](../canvas-engine.md#three-independent-version-checks) and [storage guide](../artifacts.md) describe current persistence. The proposed cross-output references and adoption rules need their own end-to-end verification.

## Reviewing a generated change

1. Capture the document identity, current edit token, target IDs and scope, exact input versions and the snapshot required for the task. The backend should run from these inputs even if the user continues editing.
2. Return a candidate with a preview, provenance, proposed changes and affected outputs. Comparing candidates should leave the saved baseline, dirty state and undo stack untouched.
3. On acceptance, check the original document and edit token, target existence and referenced versions again. Even an unrelated edit can invalidate the token. Keep a stale result inspectable and offer a new request against the current selection. Reopening or restoring the file also requires a fresh target.
4. Commit the new version and every selected reference in one transaction. Undo and redo restore the previous and new references without generating again. A rejected or empty change produces no undo entry.
5. Render exports from a fixed document and media snapshot. Edits made during export should remain visible in the editor and should leave the captured output unchanged.

The editor owns review and acceptance. The media service owns long-running work, provider calls, cancellation and retained results. The app server routes the requests. Closing a pane releases subscriptions and preview resources. Existing file notifications and working-copy conflict handling govern external writes.

## Film and media workflow

The [current film editor](../../src/ash/sessions/contrib/motion/README.md) describes supported scene editing and output. For a production workflow, each view has a distinct ordering rule.

| View       | Relationship                                                                        |
| ---------- | ----------------------------------------------------------------------------------- |
| Canvas     | Spatial containment, geometry and paint order                                       |
| Storyboard | Shot purpose, references, prompt, target duration, alternatives and narrative order |
| Timeline   | One time base for clip in/out points, tracks, text, captions, sound and keyframes   |
| Workflow   | Typed dependencies between inputs, generation, processing, composition and export   |

A shot should expose only controls supported by its model. Keep logos, captions and brand text independently editable. Replacing a shot should preserve other shots and sound. Load preview media on demand. The pane owns its playback clock. Offline rendering consumes the fixed timeline and media versions.

A form and a node editor should edit the same workflow definition. Before starting, check required inputs, port types and cycles. Node positions affect readability only. A run should pin the definition, parameters, model configuration and inputs and record each step's state, results and failures. A prompt alone cannot reproduce generated media.

When an input changes, mark dependent outputs stale and retain them for comparison. Rerun only the selected affected steps and reuse valid results. Keep each batch item linked to its outputs and failures. Paid generation requires explicit initiation. A lost acknowledgement must not trigger a potentially billable retry.

Distinguish queued, running, successful, failed and cancelled tasks. Propagate a stop request to the actual job or provider. If the provider cannot cancel, show the real execution state. Retain completed results across partial failure, cancellation and reopening.

## Acceptance scenarios

| Scenario                | Observable result                                                                                                                                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Brand poster and banner | Use one photo on two frames with independent crops. Change a shared style, save, move and reopen the package. Adopt a local image change on one frame, undo, redo and export. The other crop and version remain intact.                              |
| Recovery and conflicts  | Recover an unsaved import, report missing media, edit during save and detect an external write. A candidate returned after another edit stays available for inspection and cannot overwrite it.                                                      |
| Design and Whiteboard   | Verify component overrides, interaction branches and transitions after reopening. Move connected board objects and confirm endpoints follow.                                                                                                         |
| Presentation            | Reorder slides, edit notes, present the whole deck and return to the prior editing position.                                                                                                                                                         |
| Shared poster and film  | Produce a 15-second film with three shots. Edit one shared title and check the poster and film text. Replace one shot and check that only that clip and the affected composite change. Compare timing, sound, text and animation in preview and MP4. |
| Reusable workflow       | Change one input, inspect the affected branch and rerun it. Exercise invalid ports, a cycle, a failed batch item, duplicate submission and cancellation without repeating a charge.                                                                  |
| Website and app         | Reuse the assets and components, verify responsive layouts and test the running preview and published output separately from prototype playback.                                                                                                     |

Exercise the relevant scenarios in Browser, Electron UI and Electron with Playwright. Check focus, preserved drafts, selection context, narrow layouts, themes, non-default languages and task state through behavior, accessible attributes and layout measurements. Record the tested build and environment with any results.
