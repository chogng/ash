# Product resources

This directory owns product resources that are shared across Ash clients or
need a renderer-independent source of truth.

## Product services

`product-services/` is the release-owned trust bundle copied to
`ash-resources/product-services/` by both package assemblers. Its
`product-services.json` uses schema version 2 and lists named HTTPS Extensions sources under
`extensionSources`. Each source references its own contained `trustedRoot` file; the product's `ash`
source pins `extensions-root.json`. Roots are public verification material, never signing keys.
Both package assemblers require unique source names and every referenced regular, unlinked root file.

Packaged Desktop/server hosts and `ash code`/TUI discover this file through the shared
App Server client + `ash-install-context` boundary. Each host explicitly injects the typed result;
an explicit `ASH_PRODUCT_SERVICES_PATH` remains authoritative for development and specialized hosts.
Extensions URLs or root replacement must not move into user configuration or Plugin metadata.

`githubAccount.clientId` is the public Client ID of Ash Desktop's GitHub App, and
`githubAccount.brokerBaseUrl` is the HTTPS base URL of its authorization Worker. The Welcome
page starts browser authorization with PKCE and a loopback callback. The Worker owns the
GitHub App Client Secret and exchanges or refreshes tokens. The GitHub adapter stores access
and refresh tokens in the profile secret store and exposes only the account name and status
to the editor. This account connection is separate from Plugin connector OAuth settings.

The independent Extensions source, public root owner, publishing pipeline, and key rotation
procedure live in the private [`extensions`](https://github.com/chogng/extensions) repository.
Ash is one optional consumer: this product bundle chooses to pin that root, while Extensions
validation and publication do not depend on Ash. A root rotation must be valid in the Extensions;
Ash then updates its pinned copy before requiring metadata signed only by the rotated root.

## Application branding

Application icons are fixed and do not change with the editor color theme.
`branding/ash-app-black-512.png` is the supplied flat reference artwork for
application icons. The macOS Dock uses the layered `darwin/ash.icon`; the Linux
and Web clients have their own raster files. The Windows application icon uses
the same mark on a black rounded square in `win32/ash.svg`. The titlebar and
editor welcome page use the [IDE](icons/ide/ash-mark.svg) and
[Agent Window](icons/agent-window/ash-mark.svg) icon glyphs,
tinted by their foreground color. The system tray uses transparent monochrome
artwork from `tray/`.

- `win32/ash.ico` contains 16, 24, 32, 48, 64, 128, and 256 pixel PNG images
  rendered from `win32/ash.svg`. Run `pnpm app-icon:generate` after changing the
  Windows source and `pnpm app-icon:check` to verify the ICO.
  Electron development windows load the ICO directly. The Electron packaging
  command embeds it in `Ash.exe`.
- `darwin/ash.icon` is the editable layered macOS app icon. Its black background
  and white Ash mark are compiled into the application asset catalog on a macOS 26
  build host with Xcode 26. macOS 26 uses this asset; `darwin/ash.icns` provides
  the icon on earlier macOS versions. `darwin/ash.png` lets Electron set the
  same artwork on the Dock during development. Run `pnpm macos-icon:generate`
  after changing the `.icon` file or the macOS menu bar SVG.
- `linux/ash.png` is the Linux desktop and window icon.
- `server/` contains the Web favicon, install icons, and manifest.
- `tray/ash-black.svg` and `tray/ash-white.svg` are transparent monochrome
  tray artwork. Windows uses 16, 24, and 32 pixel PNGs across display scales.
  macOS uses 18, 27, and 36 pixel black PNGs as a system template; the 18-point
  canvas keeps Ash's visible mark in scale with other menu bar icons.

Vite copies `server/` unchanged to the renderer output root, and the browser
Workbench and Sessions pages link those stable paths. On Windows x64,
`pnpm package:desktop:win32` creates an Electron bundle and an Inno Setup
installer under `dist/`. The bundle command builds the TypeScript host and
renderer, packages a Windows App Server, embeds `win32/ash.ico` in `Ash.exe`,
and includes the required resources. The installer requires Inno Setup 6's
`ISCC.exe` on `PATH`, or its full path in `ISCC_PATH`. Both installer shortcuts
use the same application ID as the running Electron process. Run
`pnpm package:win32:verify` to launch the packaged Workbench with
Playwright after building the bundle.

The Windows Electron host installs a theme-aware tray icon, and the macOS host
installs a template menu bar icon. Clicking either icon focuses the Workbench.
Closing the last window still exits the application on Windows; macOS keeps the
application running so the Dock and menu bar icon can reopen a Workbench window.

## Replacing the application icon

Run the commands below from the repository root. The Dock, menu bar, and other
platforms use separate artwork; changing one file does not update the others.

| Where it appears                    | Edit                                                                                                                                              | Update alongside it                                                                      |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| macOS Dock and Finder               | `darwin/ash.icon/Assets/ash-white.svg` in Icon Composer; adjust `darwin/ash.icon/icon.json` there if the layer name, background, or scale changes | `darwin/ash.png` for the development Dock and `darwin/ash.icns` for older macOS releases |
| macOS menu bar                      | `tray/ash-black.svg`                                                                                                                              | `tray/ash-black-{18,27,36}.png`                                                          |
| Windows notification area           | `tray/ash-black.svg` and `tray/ash-white.svg`                                                                                                     | Both colors at 16, 24, and 32 pixels                                                     |
| Windows application                 | `win32/ash.svg`                                                                                                                                   | Run `pnpm app-icon:generate` to update `ash.ico`                                         |
| Linux and Web                       | The chosen application artwork                                                                                                                    | `linux/ash.png`, `server/favicon.ico`, `server/ash-192.png`, and `server/ash-512.png`    |
| Workbench titlebar and welcome page | `icons/ide/ash-mark.svg` and `icons/agent-window/ash-mark.svg`                                                                                    | Check its appearance in each theme                                                       |

For the macOS Dock, open `darwin/ash.icon` in Xcode's Icon Composer, replace the
layer artwork, preview the icon at small Dock sizes, and save the `.icon` file.
Keep `icon.json`'s `image-name` aligned with the file in `Assets/`. If the menu
bar mark changes, edit `tray/ash-black.svg` as a separate transparent black
image without the Dock background. Then generate and check all five macOS
outputs with Xcode 26 installed in `/Applications/Xcode.app`:

```sh
pnpm macos-icon:generate
pnpm macos-icon:check
```

Set `DEVELOPER_DIR` if Xcode is installed elsewhere.

The command compiles the `.icon` file to `darwin/ash.icns`, extracts
`darwin/ash.png` for the development Dock, and rasterizes the menu bar SVG to
18, 27, and 36 pixels. Electron marks the black menu bar image as a macOS
template so the system chooses its displayed color. The 18-pixel image sets
the layout size; the others cover 1.5× and 2× displays.

If the Windows notification area artwork also changes, regenerate both colors
at 16, 24, and 32 pixels:

```sh
for color in black white; do
  for size in 16 24 32; do
    sips -s format png -z "$size" "$size" "resources/tray/ash-${color}.svg" --out "resources/tray/ash-${color}-${size}.png" >/dev/null
  done
done
```

Keep the transparent canvas and check the **visible mark size**, not only the
PNG dimensions; a large transparent margin makes the menu bar icon appear too
small.

After replacing assets, run `pnpm app-icon:check` if the Windows application
icon changed. Set `ASH_UPDATE_PUBLIC_KEY` to a 64-digit hex public key, then run
`pnpm package:darwin:bundle --unsigned` and
`pnpm package:darwin:verify` for a local macOS package check. The
bundle command needs the full Xcode toolchain; if Command Line Tools is selected,
set `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer` for that command.
Bundling compiles `ash.icon` and checks the menu bar PNGs are present; the
verification step launches the packaged app with Playwright. Relaunch the
development or installed application to load changed menu bar PNGs, and check
the Dock and menu bar at their actual display sizes. Apple's [Icon Composer
guide](https://developer.apple.com/documentation/xcode/creating-your-app-icon-using-icon-composer)
explains layer replacement and platform previews.

## Fonts

`fonts/*.sfd` contains editable FontForge projects. The original nine projects
were imported from the Ash Type System v2.1 TTF bundle using FontForge 20230101.
`fonts/reference/` retains the unmodified input TTFs for comparison. Edit the
`.sfd` projects and keep trial exports in the system temporary directory.
The workbench and canvas renderer load approved exports from `fonts/runtime/`.

The Simplified Chinese families ship as WOFF2 from `fonts/runtime/`. To
refresh an export, use `python -m fontTools.ttLib.woff2 compress <source.ttf> -o <target.woff2>`
with FontTools and Brotli. Use the matching SC project export. Ash Sans SC
Regular also ships as a TTF for the canvas renderer. Preserve the full glyph
set and compare the decoded outlines, advances and layout tables with the
source TTF.

| Family       | Projects                                                                  | Weights       |
| ------------ | ------------------------------------------------------------------------- | ------------- |
| Ash Sans     | `AshSans-Regular.sfd`, `AshSans-Medium.sfd`, `AshSans-SemiBold.sfd`       | 400, 500, 600 |
| Ash Serif    | `AshSerif-Regular.sfd`, `AshSerif-Medium.sfd`                             | 400, 500      |
| Ash Mono     | `AshMono-Regular.sfd`                                                     | 400           |
| Ash Sans SC  | `AshSansSC-Regular.sfd`, `AshSansSC-Medium.sfd`, `AshSansSC-SemiBold.sfd` | 400, 500, 600 |
| Ash Serif SC | `AshSerifSC-Regular.sfd`                                                  | 400           |
| Ash Mono SC  | `AshMonoSC-Regular.sfd`                                                   | 400           |

Open the relevant `.sfd` in FontForge, then double-click a glyph to edit its
outline or metrics. Save changes to the `.sfd`. Use **File > Generate Fonts**
with the TrueType format to export a trial TTF. Enable OpenType layout and
retain the imported instructions for unchanged outlines. Compare the result
with the approved font before replacing the runtime files.

Ash Sans and Ash Sans SC use a 1000-unit em. FontForge splits it at 875/125.
The `hhea` and `OS/2` typographic metrics add 125 units above and below
that em for an ascender of 1000, a descender of −250 and zero line gap.
This gives the caret room for descenders while keeping capitals and Han
characters near the line center. The Windows clipping bounds cover the
tallest accents across all weights (1102 above and 257 below the baseline).
Keep these metrics in sync across both families and all weights.

Both families ship distinct Regular, Medium and SemiBold outlines for
400, 500 and 600. Ash Sans SC uses the Latin outlines, advances and OpenType
kerning of the corresponding Ash Sans weight. The Latin faces use a double-storey
`a`. Both families keep proportional digits by default. The OpenType `tnum`
feature centers each digit in a 680-unit advance. The arithmetic operators,
comparison signs and horizontal arrows share an axis near 365 units above the
baseline across weights.

The Ash Sans SC Chinese outlines use [Noto Sans SC](https://github.com/google/fonts/tree/main/ofl/notosanssc)
2.004 as the base. The starting weights on its `wght` axis are 430, 500 and
560 respectively, tuned for mixed Chinese and Latin text at interface sizes.
Additional Han characters in Ash Mono SC use the same base at 400. Ash Serif
SC additions use [Noto Serif SC](https://github.com/google/fonts/tree/main/ofl/notoserifsc)
2.003 at 400. Keep the 1000-unit advances for Han characters and full-width
punctuation. Ash Mono SC uses 600 units for Latin text, arrows and the check mark.

Ash Serif uses an additional pair positioning lookup to leave clearance after
overhanging letters such as `f`. In the Medium face, 362 composite glyphs have
the conflicting `USE_MY_METRICS` flag cleared so their explicit `hmtx` advances
apply. Check these advances after exporting. FontForge can recalculate outline
origins and composite bounds during a round trip.

The supplied Ash and upstream copyright notices are retained in
[`fonts/OFL-LICENSE.txt`](fonts/OFL-LICENSE.txt), with the complete SIL Open Font
License 1.1 text. The font sources remain under that license.

## Icons

The [Ash icon skill](../.agents/skills/svg-icon-font/SKILL.md) covers product icon artwork, registration, rendering, cleanup and font builds. The [Seti extension](../extensions/theme-seti) supplies file icons.
