---
name: agent-window-design
description: Design, implement, or review Ash Agent Window interfaces in Chat and Code. Use for component selection and reuse, visual hierarchy, interaction feedback, screenshot comparisons, and UI refinements. Excludes the standalone IDE.
---

# Agent Window design

**Let the user set the pace.** Someone may still be reading a conclusion while the agent starts the next task. Keep that text in place and make progress easy to find. When work needs a decision, bring the choices and their consequences into view.

Start with the task, the information people need to see together, and where they should resume afterward.

## Review the task in context

Use real content to judge what draws attention. A prominent action may help someone get started in an empty view and compete with their work once the view fills up. Trace the same task across the whole screen before changing a single control.

Compare reference designs at a similar width, scale, and state. Identify what a difference helps someone do. Preserve that benefit when the available space or input method changes. A screenshot shows placement and emphasis. Establish focus movement, timing, and dismissal through interaction.

Prioritize mistakes that could lose work or block progress, then steps that make people hunt for a target, then recurring visual distractions. Explain the effect on the task and what already works. After a change, look again at the whole view. Removing one distraction can reveal another or hide the only clue that an action is available.

## Choosing and reusing components

**Choose a control by what the user needs to know afterward.** A command menu names the actions available. Show the outcome near the affected object. A picker lets people compare options and keeps the current value visible after it closes.

1. **Look up existing controls first.** Before designing or changing Agent Window UI, search the [component explorer](../../../test/componentFixtures/README.md#static-website-and-index) and the codebase. Inspect the shared control's options, variants, and a production use in Chat or Code that serves the same purpose.
2. **Check the interaction.** Trace pointer and keyboard input, selection, focus, and dismissal. When adjacent actions have distinct effects, compose controls that keep their familiar keyboard behavior. For single-line edits in place, use the [inline presentation](../../../src/ash/base/browser/ui/inputbox/input-box.design.md#usage). Choose the persistent field or temporary rename editor by what should happen to the draft on Enter, Escape, and blur.
3. **Reuse the matching variant.** Use the control's public options, action slots, and theme defaults. Keep local CSS focused on layout. Do not recreate shared controls or override their hover, focus, or editing styles in page CSS. If no variant fits, identify the missing behavior and extend the component that owns it.
4. **Verify in the actual window.** Compare the result with the existing usage at rest, on hover, during keyboard focus, and while editing. Check narrow widths and light, dark, and high-contrast themes. When changing a shared control, check its other hosts too.

**Decide where a change belongs** by considering whether people would expect the same behavior on a different page or in another window.

- **Shared controls** own interactions intrinsic to the control, including keyboard navigation and focus restoration. Fix gaps where that behavior is managed.
- **Agent Window** sets conventions across Chat and Code. Enable window-specific behavior here and preserve the standalone IDE's defaults.
- **Pages** combine controls for a task, determine which objects and commands are available, and arrange them locally. The feature owns the state shown by each control.

## Protect attention

Summarize background work and let people inspect details on demand. Reserve attention badges for work that needs a response. In a collapsed group, a pending decision takes precedence over ongoing activity. When expanded, show each status beside its task.

Place permission requests beside the proposed action. Identify what it affects and what each choice allows. On failure, explain the cause and how to recover. Keep results and pending decisions available in context after notifications disappear. Prioritize actionable changes in screen reader announcements and let people read streaming output without constant interruptions.

### Action feedback

Acknowledge a press immediately. Confirm success only when the action completes. For longer operations, show progress near the initiating control and place cancellation beside it when available. Keep the target in place as feedback changes.

### Conversation and composer

Align the transcript and composer so readers can move easily between them. Limit line length for prose. Give code, tables, and diffs more width when comparison depends on seeing related content together.

As a draft grows, leave room for the passage the user is referring to. Keep attachments and references close to the draft so people can tell what they will send. Give Send and Stop priority over model and mode choices. Keep editing focus distinct from agent activity.

## Preserve the user's place

Follow new messages while the user is at the end of the conversation. When they scroll back, hold their position and offer a way to return to the latest message. When a list updates, preserve keyboard focus and keep the row under the pointer in place.

Keep ready content usable while other regions load. Reserve space when the layout is predictable. Refresh in place, preserving content, selection, and drafts. Distinguish waiting from an empty result or a failure so people know whether to wait, adjust a filter, or retry.

### Navigation and sessions

Keep global navigation stable and local tools near the objects they affect. Preserve layout preferences across pages. In narrow windows, give the conversation and composer priority while keeping the active session identifiable and switching within reach.

A session holds the context for a piece of work. A chat is one conversation in it. Avoid duplicate titles for a single chat. When several chats share a session, show both their common context and which chat is open.

Projects, pins, and Recents offer different routes to the same session. Highlight one location, favoring the route the user took. If that entry is hidden, prefer its visible counterpart in Recents. For a draft that has no list entry yet, highlight New Chat or New Session.

Use group headings for scanning and session names for identification. When a project icon already establishes membership, omit repeated default icons on child rows. Preserve meaningful differences in source, branch, and status.

## Make the scope of an action clear

**Selection identifies what is open. Hover reveals what the pointer can act on. Keyboard focus identifies where the next keystroke goes.** These can belong to different objects. Preserve selection during a temporary action. When the user dismisses a menu, restore focus to its trigger. When a command starts a new task or removes the trigger, move focus where the user can continue.

### Menus

Choose placement by what needs to stay visible. In the sidebar, open actions for one object below its trigger so the name and commands stay together. Open list-wide controls to the right so users can compare choices with the list. When space is tight, keep commands reachable and their origin clear.

While the menu is open, use a subtle highlight for the affected row or group and a stronger one for the trigger. Keep both visible when the pointer or keyboard focus moves into the menu.

Align command names for scanning. Follow the [menu row guidelines](../../../src/ash/base/browser/ui/menu/menu.design.md#agent-window-menu-rows) for icon placement in conversation menus. Where action icons appear, put them before names. Use the trailing edge for checkmarks, shortcuts, and submenu arrows. Keep submenus close to their parent item so users can retrace their path.

### Search and filters

Place search near the content it filters. Keep the field visible for repeated filtering. When search is part of choosing an item, group the field and results in one surface with a single navigation path.

Occasional search can expand in place from a toolbar. While a query affects results, keep it visible and easy to clear. Collapsing an empty field should leave focus wherever the user moved it.

### Settings and switches

Use headings to supply missing context. When navigation and the first group already identify the category, omit the repeated heading. Restore category names in results that span categories. When a saved change takes effect later, make the active value and the pending change distinguishable.

Match feedback to the target. Highlight the whole row when it is selectable. When only the control acts, highlight the control. Use a switch for an immediate binary choice and convey its value through position as well as color. A row and switch that perform one action share one tab stop.

### Form dialogs

For a simple decision, state the consequences and choices directly. Use a form when people need to edit related fields, review information together, or keep a draft. Align the title, fields, and footer. In long forms, keep the title and actions visible so people know what they are editing and how to finish or leave.

Preserve input after a failed submission so the user can correct it and retry. Ask for confirmation on close only when work could be lost. Make continuing to edit the easiest choice.

## Express relationships visually

Use consistent emphasis for comparable priorities across Chat and Code. When space is scarce, first remove redundant explanations and tuck away infrequent tools. Protect the content, current state, and next action.

### Typography and spacing

A prominent title orients people on a catalog or welcome page. Once work begins, let the content lead and use weight to distinguish sections. Give timestamps, sources, and counts less emphasis. Keep error messages and details that affect a decision easy to read in full.

Place related elements close together and leave more space between groups. Give text with the same role a consistent scale and alignment across pages. Let text wrap as space narrows or type grows.

### Corners and boundaries

Group content with alignment and space first. Let adjacent work areas share a single divider. Add a stronger outline when it clarifies an independent control or separates a raised surface from its surroundings.

Scale corners to the size and role of the surface. Small labels and inline controls need tighter corners than cards, menus, and dialogs.

**Pair an 8px row radius with a 6px radius for independent icon buttons inside it.** Both compact 32px and roomy 36px single-line navigation rows use `cornerRadius.large`. Their inline actions use `cornerRadius.medium`, like the More button in the [sidebar](../../../src/ash/sessions/browser/media/style.css).

The full-row click target shares the row’s radius. **Use only the [predefined `cornerRadius` tokens](../../../src/ash/platform/theme/common/sizes/baseSizes.ts) for rounded corners and never derive additional values from padding, borders, or focus ring offsets.**

### Icons and targets

Use the same symbol for the same action. Make navigation icons easy to spot and keep inline icons in proportion to text. A compact glyph still needs a generous target. Secondary actions may appear on hover or keyboard focus. Keep an entry point visible on touch screens.

Choose the [chevron size](../../../.github/instructions/design-tokens.instructions.md#lxicon-size--icon-font-size) by what the control does. For new artwork, follow the [Agent Window icon guidelines](../svg-icon-font/references/agent-window.md). Compare the default drawing and any optical variants in the control that uses them.

Judge alignment by the visible marks as well as their targets. When one symbol looks out of line, check the space inside its glyph before shifting a whole column or shrinking a target.

An icon and label that perform one action share a target. Independent actions need distinct targets and accessible names. Support every action by keyboard and let focus follow reading order.

### Emphasis and risk

Use a solid neutral button for the primary action and a quieter surface for secondary actions. Reserve danger colors for actions that cause loss, including deletion and discarding changes. Keep actions that preserve content visually neutral.

Use precise verbs to distinguish closing, stopping, archiving, and deleting. State prerequisites and risks beside the action. Use tooltips to clarify icons or reveal truncated text. Use sentence case for English labels, including menu items and buttons. Preserve proper names.

### Color and motion

Before choosing or reviewing colors, consult the [Agent Window color tokens](../../../docs/design-tokens.md#agent-window-color-tokens). Use the existing semantic token for each role. Check text, borders, hover and selection over both solid backgrounds and scene artwork.

Preserve hierarchy across themes and background materials. In dark themes, increase lightness from the content area to the sidebar to raised surfaces. In light themes, darken supporting text on gray backgrounds to maintain legibility. Use explicit outlines in high contrast. Reinforce color with text or shape.

Use motion to explain changes in position or state. Let the next interaction interrupt a transition. Keep content still on hover and focus. With reduced motion, the final state should communicate the full result.
