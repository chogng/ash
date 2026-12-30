---
name: ash-mod-creator
description: Build, edit and test Ash Mods, including built-in homeEffect renderers, theme packs, scene coverage, slash commands, keyword search, dependent argument suggestions, UI slots and event callbacks.
metadata:
  author: Ash
  composer-visibility: hidden
  version: "1.10.0"
  activation-context: "ash|agent window|contributes mods|ash sdk"
  activation-intent: "mod|scene pack|theme plugin|ui place|ui slot|slash command|homeEffect|home effect|new chat effect"
---

# Author an Ash Mod

For an interactive command, slot or button callback, build a local plugin unless the user wants an Ash built-in. For an interactive New Chat background, see **Build a New Chat effect**. For a reusable scene pack, see the draft and package sections. For one personal background use `ash-theme-creator`. For unrelated editor commands or tools use `ash-extension-development`.

## Change a theme pack’s defaults

- For a personal preference, use the native `/theme` picker. For a change to a pack, edit its source manifest. In the Ash checkout, the built-in scenes live in `extensions/theme-examples/package.json` under `contributes.mods[].scenes[]`. Match the requested scene IDs, using `package.nls*.json` to resolve translated labels. Change only their `coverage` fields. Keep IDs, artwork and user preferences intact.
- Run `pnpm test:unit src/ash/sessions/contrib/mods/test/browser/conversationScenes.test.ts` from the Ash root to refresh the built-in catalog and verify the manifest and picker. When a requested default changes, update the corresponding default assertions. In the picker check **Theme default**, switch to the other area and cancel. A saved user override takes precedence until the user chooses **Theme default** again.

## Implement a command or interactive view

Preserve existing contributions. Chat fences cannot install executable code. Use the installed SDK contract and inspect `examples/extensions/mod-slots` when available.

### Local or third-party package

Write three files in one directory. Use distinct names for the plugin and command. Match the version and entry point in both manifests.

`plugin.json`

```json
{
  "name": "counter", "version": "0.1.0", "displayName": "Counter", "license": "Apache-2.0",
  "extensions": { "io.github.chogng.ash": {
    "id": "example/counter", "compatibility": { "ash": ">=0.1.0" }, "permissions": [],
    "contributions": { "editorExtensions": [{
      "id": "counter", "runtime": "javascript", "api": "ash", "entrypoint": "extension.js",
      "runtimeApiVersion": 1, "activationEvents": [{ "type": "startup" }], "capabilities": ["dataChannel"]
    }] }
  } }
}
```

`package.json`

```json
{
  "name": "counter", "publisher": "example", "version": "0.1.0", "private": true,
  "main": "extension.js", "engines": { "ash": ">=0.1.0" }, "activationEvents": ["*"],
  "contributes": { "mods": [{ "id": "count", "apiVersion": 1, "commands": ["show-count"] }] }
}
```

For `extension.js` copy the handler below, replacing the import with `const { mods } = require('@ash/sdk');`, the declaration with `exports.activate = () => {` and removing the TypeScript annotation `: ModInteractionContext`. Ash supplies the SDK. No browser entry or SDK bundling is required.

Run **Install extension from workspace** with the workspace-relative directory. In **Manage local extensions**, review Node execution access and permissions with the user and enable the package. A Node plugin runs code with local process access. Never silently grant it, spoof the runtime identity or copy scripts into the renderer. Reinstall modified packages. If a command is missing, check the enabled package, granted digest, startup activation, command declaration, ID collisions and registration logs. Test disable and re-enable.

### Built-in package

For an interactive built-in, use `extensions/<name>/package.json` with a browser entry as shown below. For a theme pack, follow `extensions/theme-examples/package.json`. Declare only `scenes` and omit the executable entry. Ash automatically includes these scenes in the native `/theme` picker. Leave `/theme` to the host and avoid a second command for browsing themes.

```json
{
  "name": "counter", "publisher": "ash", "author": "Ash", "version": "1.0.0",
  "engines": { "ash": "*" }, "ashUiTargets": ["agents"],
  "browser": "./extension.ts",
  "contributes": { "mods": [{ "id": "count", "apiVersion": 1, "commands": ["show-count"] }] }
}
```

```ts
import { mods, type ModInteractionContext } from '@ash/sdk';

export function activate() {
  mods.register('count', on => {
    let count = 0;
    let step = 1;
    const show = ($: ModInteractionContext) => $.ui.place({
      id: 'counter', kind: 'band', slot: 'abovePrompt', title: 'Counter', text: String(count),
      actions: [{ id: 'add', label: 'Add ' + step }, { id: 'close', label: 'Close' }]
    });
    on('activate', $ => {
      $.command.register({
        name: 'show-count', description: 'Open counter', runOnAccept: true,
        parameters: [
          { name: 'start', description: 'Initial count', choices: ['0', '5', '10'] },
          {
            name: 'step', kind: 'option', description: 'Increment',
            choices: {
              search(query, { start }) {
                const steps = Number(start) >= 10 ? ['1', '5', '10'] : ['1', '2', '5'];
                const aliases = new Map([['1', 'one'], ['2', 'two'], ['5', 'five'], ['10', 'ten']]);
                return steps.filter(value => value.startsWith(query) || aliases.get(value)?.includes(query.toLowerCase()));
              }
            }
          }
        ]
      });
    });
    on('command.run', { command: 'show-count' }, ($, { params = {} }) => {
      const start = Number(params.start ?? 0);
      const increment = Number(params.step ?? 1);
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(increment) || increment <= 0) {
        return $.ui.place({ id: 'error', kind: 'band', title: 'Counter', text: 'Use a whole number and a positive step.' });
      }
      count = start;
      step = increment;
      show($);
    });
    on('ui.action', { id: 'counter' }, ($, e) => {
      if (e.action === 'close') return $.ui.close({ id: e.id });
      if (e.action === 'add') { count += step; show($); }
    });
    on('ui.dismiss', { id: 'counter' }, () => { count = 0; });
  });
}
```

- Bind handlers synchronously. Callbacks may await work. Register up to 16 distinct lower-case command names per Mod during `activate`. Each needs a matching `command.run` filter. Use `runOnAccept` only when the bare command makes sense. Required parameters disable immediate execution. The bridge omits attachments and chat history.
- Declare `parameters` on `$.command.register` during activation. Leave the manifest as a list of command names. Use up to 16 distinct lower-case keys starting with a letter. Positionals follow declaration order. Put required positionals first. Use `kind: 'option'` for a named value like `--step 2`. Only the last positional may use `rest: true`. Use `required: true` for mandatory values.
- Use a `choices` array for fixed suggestions. Use `choices: (params, token) => …` when only preceding values matter. Ash filters both forms locally and keeps the current prefix private.
- For keyword search, set `choices: { search(query, params, token) { … } }` on the value to search. The first call can have an empty query. Return initial choices or `[]`. Ash waits 200 ms after nonempty input and passes the decoded value up to the cursor, preserving case. Rank and filter the results yourself. Aliases and phonetic matches may return labels without a literal query match.
- Both providers can run **before submission**. They receive read-only values for earlier arguments, including manually typed values. Handle missing dependencies for reordered options. Use search only where sharing the prefix is appropriate. Keep lookups read-only, avoid logging input and check `token.isCancellationRequested` after awaits. Only extension code can supply callbacks.
- For positionals and named options, return an array or a promise of up to 128 distinct plain strings, each 1–128 characters, with no controls or surrounding spaces. Ash quotes spaces and discards cancelled, invalid or late results after at most two seconds. Validate submitted `e.params` in `command.run`. Use `e.args` for the original trimmed argument text.
- Compare `/show-count 5 --step ` with `/show-count 10 --step `. The choices should change from 1, 2, 5 to 1, 5, 10. Type `tw` with a start of 5 and accept `2`. Submit and verify that one click reaches 7. Test empty results, rapid edits, Esc and disabling the package. Late results must stay hidden.
- Place one view per interaction. Reuse its ID to update in place. Keep the theme picker and ordinary tools above the prompt. Avoid position selectors or duplicate copies. Choose a different fixed slot only when the tool calls for it. `$.ui.close({ id })` closes an owned view. `ui.dismiss` observes dismissal and cannot return UI changes. Check `$.cancellationToken` after awaits. Dispose activation resources.
- Read `$.ui.slots` for registered names. Use `slot: 'abovePrompt'` (default), `besidePrompt`, `belowPrompt`, `pane`, `transcript` (local row at the end), `sidebar`, `titlebar`, `statusLine`, `toast` (temporary) or `underlay` (decorative, no buttons). Workbench code can register additional `host.*` slots. Pick a fallback if one is absent. Never invent selectors. Check narrow layouts, navigation, Esc and **Dismiss Mod Views**.
- A `band` has a single-line title (80 characters), optional text (512) and up to eight distinct buttons (48 per label). Keep title bar and status text short. Use stable ASCII IDs up to 64 characters. Keep application, permission and confirmation controls host-owned.
- For a gallery use `$.ui.place({ id: 'picker', kind: 'scenes', source: 'mod', title: 'Themes', query: e.args })`. Include scenes in the same Mod. Use `source: 'all'` for the host catalog. The host owns preview, confirmation, accessibility and persistence. Use plain data only. Avoid DOM, HTML, CSS, URLs and scripts in placements.
- For built-ins run `node build/builtin/extensions.ts` and exercise the resulting Agent Window build. Check Enter and click in an empty chat, the action callback and teardown. Report what actually ran. For theme packs try `/theme`, then `/theme <name>` and `/theme <name> <project name>`. Only the native command applies named themes directly. A Mod placement can preview a query and requires confirmation.

## Build a New Chat effect

`homeEffect` runs only in a standalone built-in Agent Window extension. Local plugins and chat drafts cannot install one. For a visual approximation, offer a declarative scene and explain that its particles ignore pointer movement.

In the Ash checkout, follow `extensions/snow/package.json`. Set `ashUiTargets` to `["agents"]`, supply a `browser` entry and omit `main` and `ashRuntime`. Declare only `contributes.mods` with one entry containing `id`, `apiVersion: 1` and `homeEffect`. Give the title bar toggle registered `icon` and `offIcon` names and localized `turnOn`, `turnOff`, `onMessage` and `offMessage` strings.

The Worker loads the named export `createHomeEffect` directly. Use type-only SDK imports and keep state per mount. This example moves a dot across the upper part of the view.

```ts
import type { HomeEffectSurface } from '@ash/sdk';

export function createHomeEffect(surface: HomeEffectSurface) {
  let elapsed = 0;
  return surface.scene({
    update({ layout, delta }) {
      elapsed += delta;
      const x = layout.width * (0.5 + 0.35 * Math.sin(elapsed / 5));
      const color = layout.dark ? '#BCDFFF' : '#49729B';
      return { layers: [{ kind: 'dots', color, points: [x, layout.height * 0.2, 2, 0.7] }] };
    }
  });
}
```

- `surface.scene` paints ordered layers in local CSS pixels. Use `surface.animate` for custom drawing. Ash schedules frames, masks `layout.composer` and supplies `delta` in seconds, zero for reduced motion. Keep simulations within `budget.maxParticles` and release resources in `dispose`. See `sdk/typescript/README.md` under **Animated home effects**.
- Read `pointers` during `update`. Keep hover responses local and short-lived. Return small draggable `handles` where needed, end drags on `up` or `leave` and set `moving` only while an interaction settles. See `extensions/snow/browser/snow.ts` for an interactive example.
- Run `pnpm test:unit src/ash/workbench/api/test/worker/modAnimation/*.test.ts src/ash/sessions/contrib/mods/test/browser/modAnimationHost.test.ts src/ash/sessions/contrib/mods/test/browser/homeEffect.test.ts` and the effect's own tests. In **Select New Chat Effect**, switch providers. Check the title bar toggle, typing, reduced motion and teardown when the conversation starts.

## Preview declarative scene artwork in chat

In an Ash Agent Window reply, give a short description in the user's language and one closed `ash-mod` fence. The JSON is **one** entry of `package.json` → `contributes.mods`, without the array or wrapper. Keep it under 32 KiB. Use inline `art` only for chat. Browse Animated Themes opens a preview strip above the composer. Previewing a draft leaves the local `/theme` library unchanged. Applying a scene saves that scene. Add all to themes saves the whole pack without changing the active theme. Personal themes support Rename and Delete in the context menu. Installed package scenes are read-only. Use `/theme "Blue Hour" --project "My Project" --mode code` to apply a scene to Code in one project. This setting takes priority over the project, then the mode, then the global default. Choose a scope, hover or use arrow keys to preview, then click or press Enter to save, or Esc to cancel. Only confirmation changes the active theme. The draft cannot install the Mod, register commands or read files. Never claim installation or activation from a preview.

```ash-mod
{
  "id": "tide-studies",
  "apiVersion": 1,
  "gallery": { "command": "tide-studies", "title": "Tide Studies" },
  "scenes": [
    {
      "id": "swell",
      "label": "Rolling Tide",
      "coverage": "window",
      "colors": { "foreground": "#20324A", "background": "#EDF5FA" },
      "art": {
        "palette": ["#759ED7", "#FFDAB1", "#FFE5BC", "#FFFFFF"],
        "effect": "gradient", "particles": "none", "speed": "slow",
        "layers": [
          { "path": "M -220 440 Q 220 245 600 410 Q 927 530 1500 300 L 1500 800 L -220 800 Z", "fill": "#507BA7", "opacity": 0.72, "motion": { "x": 8, "y": 1, "periodMs": 24000 } },
          { "path": "M -220 422 Q 564 670 1480 428 L 1480 800 L -220 800 Z", "fill": "#245785", "motion": { "x": -12, "y": 0, "periodMs": 35000 } }
        ]
      }
    },
    {
      "id": "dusk",
      "label": "Blue Hour",
      "coverage": "content",
      "art": { "palette": ["#101C43", "#54528D", "#FFA983", "#FFE6CA"], "effect": "dusk", "particles": "stars", "speed": "gentle" }
    }
  ]
}
```

## Design within the contract

- Keep Mod and scene IDs stable and unique within their parent. Use 1–64 lowercase ASCII letters, digits or hyphens, starting with a letter or digit. Use 1–32 scenes per Mod. Give each draft scene a distinct 1–40 character label. Avoid `off` and `inherit` for labels and IDs. These names have special meanings in `/theme`. Localize titles and labels for the user.
- Every scene requires `coverage` alongside `label`, for both inline artwork and PNGs. Use `"content"` for the main conversation pane, leaving the title bar and sidebars unchanged. Use `"window"` for the full Agent Window. Only these two values are valid. The host owns placement. Keep selectors, slots and coverage out of `art`.
- In `/theme`, **Apply to** selects the mode or project, and **Background coverage** overrides the scene default for that selection. Choose **Theme default** to follow the scene again. For example, `/theme "Blue Hour" --mode code --coverage window` changes Code only. The command also accepts `--coverage content` and `--coverage default`. Omit this option with `off` or `inherit`.
- The optional `gallery` names a slash command without the slash, with no trailing hyphen. Pick a distinctive unclaimed name. Its title is 1–80 characters. The installed command opens this Mod's scenes. A name or ID argument opens a matching preview. The host owns confirmation, reduced motion, storage and teardown.
- For fixed interface colors, add `"colors": {"foreground":"#20324A","background":"#EDF5FA"}` next to `coverage`. Supply both six-digit hex values and choose a readable pair. Ash derives the interface tokens. Omit `colors` to follow the window theme.
- For inline artwork supply four #RRGGBB colors for sky, horizon, glow and particles. Pick one effect from `gradient`, `ocean`, `dusk`, `mist`, `aurora`. Pick one of `none`, `snow`, `rain`, `petals`, `stars`, `fireflies` and one speed from `slow`, `gentle`, `lively`. Optional pixel `motif` accepts 3–12 equal rows of 3–12 characters using dots and palette indices 0–3.
- Compose up to six optional `layers` back to front on a 1200 × 720 canvas. Place detail near the sides. Each layer has a hex `fill`, optional `opacity` from 0 to 1, and a `path` of up to 1024 characters. Start with M. Separate all commands and coordinates by spaces. Use explicit absolute M x y, L x y, Q cx cy x y, C cx cy cx cy x y and Z. Coordinate magnitude is at most 2400, with up to two decimals. Optional motion translates x and y from −30 to 30 percent of the canvas over an integer 10000–300000 ms, then reverses. Extend moving paths past the edges.
- Do not add scripts, raw SVG, shaders, network URLs, unknown properties or tools. Where a request needs unsupported capabilities, describe the approximation. Preserve identifiers and unaffected fields across revisions.

## When a package is requested

For a scene-only package use the manifest above with up to 16 Mods. Replace `commands` with `scenes` and optional `gallery` and omit the browser entry. The public type is `ModContribution` from `@ash/sdk`. Packaged scenes can use PNGs with `still`, optional `motion` and `sprites` as in `extensions/theme-examples`. Never mix these fields with `art`. Keep `commands` and `gallery` mutually exclusive.

Verify manifest parsing, preview and cancellation in the target host when available. Check an unrelated conversation, the entire window, reduced motion and reload after applying. Report what ran and any missing host coverage. Never publish or change another project merely to preview a draft.
