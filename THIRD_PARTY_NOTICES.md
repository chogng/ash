# Third-party notices

Ash Desktop directly distributes the following third-party components.
Release packaging must include this file and the referenced license and notice
texts.

| Component                                                                   | Version                                                        | License used by Ash                               | License text                                                                                             |
| --------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| [DOMPurify](https://github.com/cure53/DOMPurify)                            | 3.4.17                                                         | Apache-2.0, selected from `MPL-2.0 OR Apache-2.0` | [`licenses/DOMPurify.txt`](licenses/DOMPurify.txt)                                                       |
| [FFmpeg](https://ffmpeg.org/)                                               | [Target-specific builds](third_party/ffmpeg/runtime-lock.json) | GPL-enabled                                       | [Notices and sources](third_party/ffmpeg/NOTICE)                                                         |
| [SheetJS CE](https://sheetjs.com/)                                          | 0.20.3                                                         | Apache-2.0                                        | [`licenses/SheetJS.txt`](licenses/SheetJS.txt)                                                           |
| [pptx-viewer-core](https://github.com/ChristopherVR/ooxml)                  | 5.1.2, with ooxml-core 3.6.0                                   | Apache-2.0                                        | [`licenses/PptxViewerCore.txt`](licenses/PptxViewerCore.txt)                                             |
| [statrs](https://crates.io/crates/statrs)                                   | 0.19.1                                                         | MIT                                               | [`licenses/statrs.txt`](licenses/statrs.txt)                                                             |
| [libm](https://crates.io/crates/libm)                                       | 0.2.16                                                         | MIT                                               | [`licenses/libm.txt`](licenses/libm.txt)                                                                 |
| [ryu-js](https://crates.io/crates/ryu-js)                                   | 1.0.4                                                          | BSL-1.0                                           | [`licenses/ryu-js.txt`](licenses/ryu-js.txt)                                                             |
| [regex-automata](https://crates.io/crates/regex-automata)                   | 0.4.19                                                         | MIT                                               | [`licenses/regex-automata.txt`](licenses/regex-automata.txt)                                             |
| [url](https://crates.io/crates/url)                                         | 2.5.9                                                          | MIT                                               | [`licenses/url.txt`](licenses/url.txt)                                                                   |
| [ooxml-numfmt](https://crates.io/crates/ooxml-numfmt)                       | 0.2.3                                                          | MIT                                               | [`licenses/ooxml-numfmt.txt`](licenses/ooxml-numfmt.txt)                                                 |
| [YAML](https://github.com/eemeli/yaml)                                      | 2.9.1                                                          | ISC                                               | [`licenses/YAML.txt`](licenses/YAML.txt)                                                                 |
| [Marked](https://github.com/markedjs/marked)                                | 18.0.14                                                        | MIT and bundled Markdown notice                   | [`licenses/Marked.txt`](licenses/Marked.txt)                                                             |
| [Shiki](https://github.com/shikijs/shiki)                                   | 4.6.0                                                          | MIT                                               | [`licenses/Shiki.txt`](licenses/Shiki.txt)                                                               |
| [VS Code Oniguruma bindings](https://github.com/microsoft/vscode-oniguruma) | 1.7.0                                                          | MIT                                               | [`licenses/VSCodeOniguruma.txt`](licenses/VSCodeOniguruma.txt)                                           |
| [Oniguruma](https://github.com/kkos/oniguruma)                              | commit `08d36110c5`                                            | BSD-2-Clause                                      | [`licenses/Oniguruma.txt`](licenses/Oniguruma.txt)                                                       |
| [harfbuzzjs](https://github.com/harfbuzz/harfbuzzjs)                        | 1.6.3                                                          | MIT                                               | [`licenses/Harfbuzzjs.txt`](licenses/Harfbuzzjs.txt)                                                     |
| [jsQR](https://github.com/cozmo/jsQR)                                       | 1.4.0                                                          | Apache-2.0                                        | [`licenses/jsQR.txt`](licenses/jsQR.txt)                                                                 |
| [Koffi](https://koffi.dev/)                                                 | 3.3.3                                                          | MIT                                               | [`licenses/Koffi.txt`](licenses/Koffi.txt)                                                               |
| [fontkit](https://github.com/foliojs/fontkit)                               | 2.0.4                                                          | MIT                                               | [`licenses/Fontkit.txt`](licenses/Fontkit.txt), [dependency licenses](licenses/FontkitDependencies.txt)  |
| [Kurbo](https://github.com/linebender/kurbo)                                | 0.13.1                                                         | MIT                                               | [`licenses/Kurbo.txt`](licenses/Kurbo.txt)                                                               |
| [linesweeper](https://github.com/jneem/linesweeper)                         | 0.5.0                                                          | MIT                                               | [`licenses/Kurbo.txt`](licenses/Kurbo.txt)                                                               |
| [Visual Studio Code](https://github.com/microsoft/vscode) editor source     | commit `004a1fbb1658e61048b29d76e2ce380adfa18680`              | MIT                                               | [`third_party/vscode/LICENSE.txt`](third_party/vscode/LICENSE.txt)                                       |
| [Seti UI](https://github.com/jesseweed/seti-ui)                             | commit `2d6c5e68b4ded73c92dac291845ee44e1182d511`              | MIT                                               | [`extensions/theme-seti/icons/ThirdPartyNotices.txt`](extensions/theme-seti/icons/ThirdPartyNotices.txt) |

[Lobe Icons](https://github.com/lobehub/lobe-icons) supplies the DeepSeek, Gemini,
Grok, Kimi, Meta, Z.ai, and Zhipu artwork under [MIT](licenses/LobeIcons.txt).
Ash normalizes the SVGs for the icon font.

The Excel import icon uses the [Ash Marketplace Sheets artwork](https://github.com/chogng/extensions/blob/8e2b29fe0bf1ce4c86c1c6a25ae78ea9c449e8ab/src/plugins/sheets/0.8.0/assets/icon.svg)
under [MIT](licenses/MarketplaceSheets.txt). Microsoft Excel is a trademark of Microsoft Corporation.

The component-owned paths above are the canonical repository sources. Release packaging must copy their contents into the application license staging directory alongside this notice instead of maintaining duplicate source-controlled copies.

Transitive dependencies and third-party material distributed by Electron or
native runtimes remain governed by their own accompanying notices. Before a
release, the packaging pipeline must retain those upstream notices and verify
that this direct-dependency list still matches `package.json` and the
Rust components linked into the shipped `ash` executable.
