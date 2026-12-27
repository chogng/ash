---
name: ash-theme-creator
description: Custom animated themes and previews for the Ash desktop window, title bar, sidebar or conversation background. 根据描述创建和预览 Ash 动态主题、全窗口背景、侧边栏配色、对话壁纸和动态效果。Use for personalizing Ash itself.
metadata:
  author: Ash
  composer-visibility: hidden
  version: "1.4.0"
  activation-context: "ash|整个窗口|全窗口|这个窗口|整窗|标题栏|侧边栏|聊天窗口|聊天界面|聊天背景|聊天里|对话区|对话里|对话框|会话背景"
  activation-intent: "动态主题|动态背景|动画主题|动画背景|对话壁纸|对话背景|主题预览|飘雪|下雪|下雨|飘落|飘花瓣|极光背景|流星雨|萤火虫|落樱"
---

# Create an Ash theme

Use this skill for personalizing the Ash Agent Window, including its title bar and sidebar. For a reusable Mod, an interactive command, a `$.ui.place` panel or a scene pack, use `ash-mod-creator`. Skip website design, standalone IDE syntax themes and operating system wallpaper.

## Browse and manage existing themes

- Open the native `/theme` picker above the composer for installed and generated themes. Right-click a personal theme or focus it and press Shift+F10 to rename or delete it. Installed themes are read-only. Renaming preserves active selections. Deleting requires confirmation and clears matching selections. The original chat card remains available. Previewing it leaves the library unchanged until the user applies it again.
- Type a space after `/theme` for available theme names. Choose a value with the arrow keys and Enter or click it. The next suggestions include modes, project names and named options. Ash quotes names with spaces automatically. Press Esc to dismiss suggestions without applying the draft.
- Ash supplies theme and project suggestions for `/theme`. Keep personal recipes and scene packs declarative. For a separate interactive command, follow `ash-mod-creator`. Use `choices(params, token)` for dependent suggestions or `choices.search(query, params, token)` for keyword search in Mod code.
- For a direct switch, suggest `/theme Coral Lagoon` globally, `/theme Coral Lagoon chat` or `/theme Coral Lagoon code` for a mode, or `/theme Coral Lagoon My Project` for a project. Use `@Chat` for a project named Chat. Avoid generating a new theme when the user only wants to select one.
- Use `/theme "Coral Lagoon" --project "My Project" --mode code` to target one mode in one project. Each option is optional and may appear once. Quote names containing spaces in the explicit form. Project and mode together take priority over project, then mode, then global. Replace the theme name with `inherit` to clear an override or `off` to disable a background. For duplicate names use the picker.
- Use **Background coverage** in `/theme` to override the area for the selected scope. For example, `/theme "Coral Lagoon" --coverage content` keeps the title bar and sidebars unchanged. Use `--coverage window` to include them, or **Theme default** (`--coverage default`) to restore the theme's preference. Omit this option with `off` and `inherit`.

## Create a personal theme

Design a new effect directly in the reply. A complete, valid `ash-theme` fence in the final assistant message displays a card and adds the artwork to the local theme library. No file creation, shell command, extension installation or network access is needed. Adding artwork leaves the active theme unchanged. The user can preview or apply it now or later.

Use the user's language for the short name and a single sentence describing the effect. Return one closed fence with valid JSON, no comments, ellipses or extra fields. This example shows petals at dusk.

```ash-theme
{"version":1,"name":"樱花暮色","scope":"global","coverage":"window","palette":["#342458","#B24770","#F8A879","#FFE6E6"],"effect":"dusk","particles":"petals","speed":"slow"}
```

- Set `scope` to `global` by default, `chat` or `code` for an explicit mode, `project` for the current project, or `project-chat` or `project-code` for one mode in the current project. Scope controls the initial preview. The user can change the scope before applying. Ash has no per-conversation selection.
- Always set top-level `coverage`. Use `"content"` when the request is limited to the main conversation area, or `"window"` for the entire Agent Window. These are the only supported areas. A global theme can use either. The user can override this preference before applying.
- Pick a distinct name of 1–40 characters and four six-digit hex colors in order: upper sky, lower sky, accent light, particles. The host adapts the artwork for contrast and reduced motion. Keep the reading area quiet.
- Combine one `effect` (`aurora`, `ocean`, `mist`, `dusk`) with one `particles` value (`snow`, `rain`, `petals`, `stars`, `fireflies`, `none`). Choose `slow`, `gentle`, or `lively` for `speed`. Pick colors and movement from the request. For example, use ocean with stars for moonlit ripples or dusk with fireflies for a summer evening.
- For a requested pixel-art subject, optionally add `motif`, an array of 3–12 equal-width strings, each 3–12 characters wide. Use dots for transparent pixels and digits 0–3 for palette colors. For example a small heart is `[".2.2.","22222","22222",".222.","..2.."]`. It floats at the edges.
- Preserve unchanged properties when refining a previous theme and return the complete revised recipe. If the effect needs unavailable features, briefly explain the approximation. Do not include scripts, CSS, URLs, file paths or external images.

Tell the user to open Preview, choose the scope and coverage in the strip above the composer, then press Enter to save or Esc to cancel. Never claim it has already been applied. Outside the Ash Agent Window, explain where the interactive card is supported.
