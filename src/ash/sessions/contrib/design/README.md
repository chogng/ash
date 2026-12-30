# Design

[Design](browser/design.contribution.ts) registers the workspace, properties pane, interaction editor and restore command. [DesignWorkspace](browser/designWorkspace.ts) hosts the shared [Canvas Editor](../artifact/README.md#ownership-and-maintenance) and releases the HTML preview when the workspace hides.

[InteractionEditor](browser/interactionEditor.ts) edits connections and starts previews. The [play button](browser/artboardPlayButton.ts) also works with properties collapsed. [InteractionCommands](common/interactionCommands.ts) updates the document. [InteractionPlayback](common/interactionPlayback.ts) owns navigation, overlays, scroll offsets and variables for the lifetime of a preview.

The [Code contribution](browser/designCode.contribution.ts) displays and exports the document snapshot. The [generator](browser/designCodeGenerator.ts) supplies HTML, CSS and SVG to Code and preview. **Build with Agent** prepares an unsent chat. A managed Design opens its editable working copy with the selected layer IDs and text range, when present. A standalone file attaches `design.html` with the resolved artwork and omits the library catalog. Generated HTML cannot write back to canvas layers.

## Design systems

### Personal library

Open **Settings → Design → Design systems**. **Import folder** reads `tokens.json` and an optional `README.md` from the chosen directory. Try the [Harbor example](../../../../../examples/design-systems/Harbor/README.md). **Import file** takes a [manifest](../../../../../examples/design-systems/Harbor/tokens.json) or ZIP. Review each theme, expand **Inspect tokens** for resolved values or **View tokens.json** for the source, edit the name and usage notes, then save. The profile keeps a copy, so the source can move or go offline.

Search by name or theme. Open an item to preview its saved version. The pin sets or clears the personal default. The menu can edit the name and notes, export, replace or remove a system. A replacement keeps its identity. Removing the default also clears the preference. Existing documents keep their installed versions.

**Export ZIP** packages the manifest and optional usage notes under one folder. Import the ZIP as a new system to give it an independent identity, or choose **Replace from file** to update an existing system. Check the manifest before sharing. Custom fields in the original JSON travel with it.

### Extract and apply with an agent

1. Choose **Extract with agent…**. Desktop accepts a project folder or up to 24 source files. The browser accepts up to 24 UTF-8 text files totaling at most 512 KiB. Include a theme declaration and a component that uses it.
2. Inspect the attachments and the request in the new Design chat. The draft starts with **No design system**. Sending it grants the normal attachment access. An extraction request alone leaves the canvas untouched.
3. Review the agent's proposed name, reported sources, usage notes, theme samples and token values. Cancel to discard it. Saving makes the accepted system available in that conversation. The personal default stays unchanged.
4. Request artwork in the same conversation, or start a Design or Slides chat and use its design system picker. **Automatic** follows the personal default. **No design system** opts out. An explicit choice can include up to four systems. Try “Make a dark Harbor cover with the title Tide tables. Use the display style and the link color for a small accent.”
5. On an existing canvas, open **Design resources → Libraries → Use design systems**. Enable the systems the agent should use. The document supplies its own saved versions on later turns.

The [bundled guide](../../../../../crates/skills/assets/ash-design-systems/SKILL.md) describes the agent contract. The agent reads definitions by page and can bind theme, fill, text style, shadow and supported measurements to native layers. Padding and gap require an auto layout frame. A radius token can guide design decisions, but the canvas edit tool has no radius property.

### Work directly on a canvas

On an empty Design canvas, select a system preview to install it and insert editable type and color samples in one undo step. **Blank frame** keeps the size presets available. **Import design system** reads a JSON manifest or an `.ash-design-library` into this document only. A system with only measurements or components stays available in the properties pane.

On an existing canvas, open **Design resources** → **Libraries** → **Add library**. In **Bindings and modes**, change a collection mode on a selected frame or clear the selection to change the document default. Imported text styles are available in the text style picker. **Check updates** stages changes from the original file or personal library. The comparison includes theme-specific shadows and usage notes. **Accept update** changes the snapshot in one undo step. Reopening a saved design uses its snapshot offline.

### Source format

The [token reader](../canvasEditor/common/model/canvasDesignTokens.ts) accepts version 1 JSON with ordered color themes, hex or comma-separated RGB colors, aliases in braces, text style groups, numeric spacing, radius and size tokens, shadow stacks and plain text usage notes. The first theme supplies missing values. Text sizes use pixels with a 16 px root for rem conversion. Unitless line heights multiply the font size. Use a pixel string for an absolute line height. Font stacks use installed fonts. Import skips scripts, stylesheets, font files and component bundles. Use Ash libraries for native components and media.

A profile UUID identifies a saved system. A file URI identifies a direct document import. Theme IDs and token names identify definitions, so reordering is safe. A renamed token counts as a removal and addition. The [start picker](browser/designStartPicker.ts) shows up to four enabled systems with color or text samples. [Frame generation](common/designSystemFrame.ts) uses current document modes for both previews and insertion.
