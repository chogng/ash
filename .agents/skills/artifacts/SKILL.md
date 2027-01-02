---
name: artifacts
description: Design, implement, or review Ash Agent Window artifact editors under src/ash/sessions/contrib. Use for artifact and canvasEditor interfaces, workspace boundaries, editor state, menus, properties, public sharing, naming, and reuse across Slides, Whiteboard, Design, Motion, Docs, Sheets, or Data. Applies only to Ash source changes and design work.
---

# Ash artifact editors

Follow [Agent Window design](../agent-window-design/SKILL.md) and [Sessions](../sessions/SKILL.md) for window layout, contribution registration, and verification. Use the [canvas workspace reference](references/canvas-workspaces.md) when changing a canvas editor or its shared interfaces.

## Establish the boundary

Trace one operation from [startup](../../../src/ash/sessions/sessions.common.main.ts) through registration, resource resolution, mounting, command execution, the resulting state change, and disposal. Check [current behavior](../../../src/ash/sessions/contrib/artifact/README.md) against production code. Keep [product goals](../../../docs/design/artifact-workspaces.md) separate from implemented features.

| Question | Owner |
| --- | --- |
| Would Docs or Sheets need this without a canvas? | `artifact` owns the catalog, artifact host, title actions, shared menus, versions, assets and conversation handoff. Editors can consume these independently. |
| Does it share a resource or manage a link? | [share](../../../src/ash/sessions/contrib/share/browser/shareActions.ts) owns the Share command and dialog. Use the same resource identity across the [supported entry points](../../../src/ash/sessions/contrib/artifact/README.md#export-and-sharing). Only **Create and copy link** and **Update shared copy** upload content. Return HTML files or a typed payload from `render`. Supply `immutable` for a fixed snapshot. Keep resource selection, preview and filtering in the owning contribution. Share owns the provider, storage, expiration and revocation without importing callers. |
| Does it depend on the shape model, drawing, or canvas selection? | `canvasEditor` owns working copies, history, document commands, widgets, contributions, property controls and navigation. Keep geometry in `common` and pointer capture in the browser controller. |
| Does the decision require the meaning of a page, a board, or an output format? | The feature selects shared capabilities and owns its content rules, operations and [export actions](../../../docs/design/export.md#artifact-commands). Keep sibling features independent. |
| Does it concern a window region or its visibility? | Use the existing Sessions part or view container. Supply layout requirements through registration. |

Compare one shared operation and one deliberate difference before introducing an API. Identify the caller, lifetime, and minimal input for each. Prefer an existing method, option, or callback. A new output format can belong to an existing workspace. A new editor needs its own editing model or workflow.

## Choose files and state owners

- Follow [VS Code architecture](../vscode-architecture/SKILL.md). Inspect the closest upstream registration, action and widget when justifying a split. Name a module for its primary object. `slides` denotes the feature and `slide` denotes a single slide or one of its parts. Preserve existing command and view IDs.
- Keep `*.contribution.ts` for registration. Let the workspace assemble the live editor. Split a view or tool when it owns interactions, state or cleanup. Merge pass-through controllers, one-use wrappers and identical property panes.
- Compare two panes of one document and two panes of different documents. Persist content in the model. Keep selection, viewport, current page, tool and view choices local to the editor. Record a user edit once in undo history.
- Validate the originating instance and context when a command runs. Recheck after asynchronous work and before mutation. Exercise hidden, closed, detached and refocused editors.

## Deliver and verify

For design work, show the affected tree, current and proposed signatures, owners, runtime call paths and removable files. Honor requests for design only. For implementation, test the affected commands, links, file formats, restoration, focus and undo. Check localization and keyboard help for exposed actions. Update the current contract and retire obsolete proposals when behavior changes.
