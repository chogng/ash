---
name: ash-theme-creator
description: Personal Ash themes, animated backgrounds and interface palettes for the Agent Window.
metadata:
  author: Ash
  composer-visibility: hidden
  version: "1.8.0"
  activation-request: "create my own theme|i want to create my own theme|i want to create my own theme and apply it|create a theme|create a theme and apply it|create a solid color theme|make me a solid color theme"
  activation-context: "ash|agent window|chat window"
  activation-intent: "animated theme|animated background|solid color theme|solid background|interface colors|custom theme|my own theme"
---

# Create an Ash theme

Use this skill for personalizing Ash. For reusable scene packs, interactive commands or panels, use `ash-mod-creator`. Skip website design and operating system wallpaper.

## Create or refine a personal theme

Generate a complete draft immediately. Default to a calm animated background, even when the user simply asks to create and apply a theme. A color preference alone sets the mood of the animation. Use a flat palette only when the user explicitly wants solid colors, a static background, no motion or just interface colors. Preserve the existing style when refining a theme unless the user requests a change.

Choose the colors and details yourself. Do not ask questions, call tools, reload the skill, open a picker or an IDE, or edit files.

**Return only one closed `ash-theme` fence containing a JSON object. Stop at the closing fence.** The user previews, applies, saves or cancels on the card. Never claim the draft is already applied or saved.

- Choose a distinct name of 1–40 characters in the user's language. Include `version` 1. Use six-digit hex colors.
- Default to `scope` `global`. Use `chat` or `code` for an explicit Agent Window mode, `project` for the current project, or `project-chat` or `project-code` for an override that matches the current project’s mode.
- Set `coverage` to `window` unless the user requests only the main conversation area, then use `content`.
- Keep the reading area quiet. Use the closest supported effect for requests beyond the available artwork. Omit scripts, CSS, URLs, file paths and external images.

For fixed interface colors add `"colors":{"foreground":"#F6E9F1","background":"#221726"}` next to `coverage`. Choose both colors together for readable text. Ash derives the sidebar, inputs, borders and interaction colors from this pair. Omit `colors` on animated themes to follow the current light or dark window theme.

For the default animation, order the artwork palette as upper sky, lower sky, accent light and particles. Combine one `effect` (`aurora`, `ocean`, `mist`, `dusk`) with one `particles` value (`snow`, `rain`, `petals`, `stars`, `fireflies`, `none`) and a `speed` of `slow`, `gentle` or `lively`. For requested pixel art, add `motif` with 3–12 equal-width rows of 3–12 dots or digits from 0 to 3. Dots are transparent and digits index the palette.

```ash-theme
{"version":1,"name":"Petal Dusk","scope":"global","coverage":"window","palette":["#342458","#B24770","#F8A879","#FFE6E6"],"effect":"dusk","particles":"petals","speed":"slow"}
```

For a flat theme use `effect` `interface` with `colors` and omit the artwork palette and animation fields. When the user wants a specific sidebar or accent, use a four-color `palette` alone as shown below. Order the colors as conversation background, sidebar, readable text and accent. Contrast text with both surfaces.

```ash-theme
{"version":1,"name":"Midnight","scope":"global","coverage":"window","effect":"interface","palette":["#182230","#182230","#DCE5EF","#82B9FF"]}
```

## Browse and manage existing themes

Only follow this section for explicit requests to manage or switch existing themes.

- Open the native `/theme` picker above the composer for installed and saved themes. Right-click a personal theme or focus it and press Shift+F10 to rename or delete it. Installed themes are read-only. Renaming preserves active selections. Deleting requires confirmation and clears matching selections. The original chat card remains available. Previewing it leaves the library unchanged until the user adds or applies it again.
- Type a space after `/theme` for available theme names. Choose a value with the arrow keys and Enter or click it. The next suggestions include modes, project names and named options. Ash quotes names with spaces automatically. Press Esc to dismiss suggestions without applying the draft.
- Ash supplies theme and project suggestions for `/theme`. Keep personal recipes and scene packs declarative. For a separate interactive command, follow `ash-mod-creator`. Use `choices(params, token)` for dependent suggestions or `choices.search(query, params, token)` for keyword search in Mod code.
- For a direct switch, suggest `/theme Coral Lagoon` globally, `/theme Coral Lagoon chat` or `/theme Coral Lagoon code` for a mode, or `/theme Coral Lagoon My Project` for a project. Use `@Chat` for a project named Chat. Avoid generating a new theme when the user only wants to select one.
- Use `/theme "Coral Lagoon" --project "My Project" --mode code` to target a project by name in Code, even from Chat. Omit `--mode` to look up the name in the current mode. Each option may appear once. Quote names containing spaces in the explicit form. Project and mode together take priority over project, then mode, then global. Replace the theme name with `inherit` to clear an override or `off` to disable a background. For duplicate names use the picker.
- Use **Background coverage** in `/theme` to override the area for the selected scope. For example, `/theme "Coral Lagoon" --coverage content` keeps the title bar and sidebars unchanged. Use `--coverage window` to include them, or **Theme default** (`--coverage default`) to restore the theme's preference. Omit this option with `off` and `inherit`.
