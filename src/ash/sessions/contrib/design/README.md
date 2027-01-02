# Design

[Design](browser/design.contribution.ts) registers the workspace, properties pane, interaction editor and restore command. [DesignWorkspace](browser/designWorkspace.ts) hosts the shared [Canvas Editor](../canvasEditor/README.md).

An empty design shows [DesignEmptyView](browser/designEmptyView.ts). Choosing a size adds one editable frame to the current canvas. Deleting the last object or undoing its creation brings the choices back unless the canvas still has comments or a custom background.

The **Frame presets** menu inserts another frame on a populated canvas. **Create size variants** creates three editable copies of a selected top-level frame at 1080 × 1080, 1080 × 1920 and 1200 × 628. Each copy preserves the artwork's proportions and centers it in the new frame. One undo removes the batch. Locked frames, components and instances are ineligible.

The [canvas guide](../canvas/README.md) covers layout, component inheritance, variables, vector paths and rendering. Design's [Motion tool](../motion/browser/motion.contribution.ts) edits position, rotation and opacity keyframes on selected objects. The [film editor](../motion/README.md) owns scenes, the storyboard and film output.

## Prototype playback

[InteractionEditor](browser/interactionEditor.ts) edits connections and starts previews. The [play button](browser/artboardPlayButton.ts) also works with properties collapsed. [InteractionCommands](common/interactionCommands.ts) updates the document. [InteractionPlayback](common/interactionPlayback.ts) owns navigation, overlays, scroll offsets and variables for the lifetime of a preview.

**Play** in the top right (Cmd+Enter on macOS, Ctrl+Enter elsewhere) starts on the selected layer’s artboard. With no matching selection it tries a flow starting point, the first interactive artboard, then the first visible artboard. The menu groups prototypes and static artboards and can start either without changing the selection. Escape closes the top overlay or exits playback.

Try [Window Garden](../../../../../examples/design-prototypes/WindowGarden.ash) using **Your library → New → Import Ash file…**. Play **Sweet basil**, choose **Add to cart** to open an overlay, then **Keep browsing** to dismiss it or **Confirm pickup** to navigate to another artboard. The example uses local interactions only. Select a button layer in the editor and expand **Interactions** to inspect its trigger, action and destination.

**[Ask Ash](../canvasEditor/browser/controller/canvasAskActions.ts)** prepares a chat draft with the selected layers or text range. A managed Design keeps its editable canvas in the conversation.

Interaction rules and flow starts belong to the document. A navigation target is a top-level artboard. **Change to** targets another variant in the same component set. Instances inherit rules and can override them. Removing a target clears its connections in the same edit. Undo restores both.

Each preview evaluates actions in order and takes the first matching branch. Expressions refer to typed variables by ID. Preview values and modes stay local to playback. Fixed layers stay above scrolling siblings. Sticky layers stop at the top within their parent bounds. Navigation can reset the destination's nested scroll offsets. Restart clears the preview state. [Interaction tests](test/common/interactions.test.ts) cover the model and [workspace tests](test/browser/designWorkspace.test.ts) cover the editor.

**Export website** writes `site.html` with navigation and an SVG for each visible top-level frame. Retired `ash-artifacts:/sites` resources keep their autosave identity when opened in Design. See [canvas output](../../../../../docs/design/export.md#static-canvas-exports) for format limits.

## Agent-authored prototypes

For app and website designs, the agent can create a playable flow alongside the editable artwork. Static artwork needs no interaction rules. Both `create_artifact` and `edit_bound_canvas` use the same [canvas edits](../../../../../crates/app-server-protocol/src/protocol/app_tools/artifact_edits.rs). The [planner](../../../../../crates/canvas/src/store/tools/prototype.rs) checks links against the completed batch before saving.

1. Add a visible root frame for each screen or dialog. Give it an `artboard` edit with a name. Set `flow` to a journey name on the starting frame. An empty flow clears that starting point.
2. Add a nested frame for each button and place the text inside it. Attach the `interaction` to the button frame so the entire control responds. For example, a click can open an overlay, swap it for another, close it, navigate to a screen or go back. Use a destination frame ID for `navigate`, `overlay` and `swap`.
3. To revise a rule, read the current revision and layer. Set `id` to the layer ID and `rule` to the existing `interactions[].id`. The edit replaces that one rule with a single action. Use a fresh UUID to add a rule or `removeInteraction` to remove one. The editor can refine transitions and add more actions. Keep existing multi-action rules intact unless replacing them is intended.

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

The [token reader](../designSystem/common/designTokens.ts) accepts version 1 JSON with ordered color themes, hex or comma-separated RGB colors, aliases in braces, text style groups, numeric spacing, radius and size tokens, shadow stacks and plain text usage notes. The first theme supplies missing values. Text sizes use pixels with a 16 px root for rem conversion. Unitless line heights multiply the font size. Use a pixel string for an absolute line height. Font stacks use installed fonts. Import skips scripts, stylesheets, font files and component bundles. Use Ash libraries for native components and media.

A profile UUID identifies a saved system. A file URI identifies a direct document import. Theme IDs and token names identify definitions, so reordering is safe. A renamed token counts as a removal and addition. The empty view shows up to four enabled systems with color or text samples. [Frame generation](common/designSystemFrame.ts) uses current document modes for both previews and insertion.
