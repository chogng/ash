# Third-party notices

Ash Desktop directly distributes the following third-party components.
Release packaging must include this file and the referenced license and notice
texts.

| Component                                                                   | Version                                           | License used by Ash                               | License text                                                                                             |
| --------------------------------------------------------------------------- | ------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| OpenAI Codex socket-security helpers                                        | commit `dafb6781ee`                               | Apache-2.0                                        | [`LICENSE-APACHE`](crates/uds/LICENSE-APACHE), [`NOTICE`](crates/uds/NOTICE)                             |
| OpenAI Codex environment and model-facing IDs                               | commit `48056df0e4`                               | Apache-2.0                                        | [`LICENSE-APACHE`](crates/uds/LICENSE-APACHE), [`NOTICE`](crates/environment-id/NOTICE)                  |
| OpenAI Codex UI plugin host and runtime                                     | commit `cc02805fc5`                               | Apache-2.0                                        | [`LICENSE-APACHE`](crates/uds/LICENSE-APACHE), [`NOTICE`](crates/plugin-host/NOTICE)                     |
| OpenAI Codex plugin archive verification                                    | commit `cc02805fc5`                               | Apache-2.0                                        | [`LICENSE-APACHE`](crates/uds/LICENSE-APACHE), [`NOTICE`](crates/plugin-archive-verification/NOTICE)     |
| [DOMPurify](https://github.com/cure53/DOMPurify)                            | 3.4.17                                            | Apache-2.0, selected from `MPL-2.0 OR Apache-2.0` | [`licenses/DOMPurify.txt`](licenses/DOMPurify.txt)                                                       |
| [YAML](https://github.com/eemeli/yaml)                                      | 2.9.1                                             | ISC                                               | [`licenses/YAML.txt`](licenses/YAML.txt)                                                                 |
| [Marked](https://github.com/markedjs/marked)                                | 18.0.14                                           | MIT and bundled Markdown notice                   | [`licenses/Marked.txt`](licenses/Marked.txt)                                                             |
| [Shiki](https://github.com/shikijs/shiki)                                   | 4.6.0                                             | MIT                                               | [`licenses/Shiki.txt`](licenses/Shiki.txt)                                                               |
| [VS Code Oniguruma bindings](https://github.com/microsoft/vscode-oniguruma) | 1.7.0                                             | MIT                                               | [`licenses/VSCodeOniguruma.txt`](licenses/VSCodeOniguruma.txt)                                           |
| [Oniguruma](https://github.com/kkos/oniguruma)                              | commit `08d36110c5`                               | BSD-2-Clause                                      | [`licenses/Oniguruma.txt`](licenses/Oniguruma.txt)                                                       |
| [harfbuzzjs](https://github.com/harfbuzz/harfbuzzjs)                        | 1.6.3                                             | MIT                                               | [`licenses/Harfbuzzjs.txt`](licenses/Harfbuzzjs.txt)                                                     |
| [Koffi](https://koffi.dev/)                                                 | 3.3.3                                             | MIT                                               | [`licenses/Koffi.txt`](licenses/Koffi.txt)                                                               |
| [fontkit](https://github.com/foliojs/fontkit)                               | 2.0.4                                             | MIT                                               | [`licenses/Fontkit.txt`](licenses/Fontkit.txt), [dependency licenses](licenses/FontkitDependencies.txt)  |
| [Paper.js](https://github.com/paperjs/paper.js)                             | 0.12.18                                           | MIT                                               | [`licenses/Paper.txt`](licenses/Paper.txt)                                                               |
| [paperjs-offset](https://gitlab.com/glenzli/paperjs-offset)                 | 2.2.1                                             | MIT                                               | [`licenses/PaperjsOffset.txt`](licenses/PaperjsOffset.txt)                                               |
| [Visual Studio Code](https://github.com/microsoft/vscode) editor source     | commit `004a1fbb1658e61048b29d76e2ce380adfa18680` | MIT                                               | [`third_party/vscode/LICENSE.txt`](third_party/vscode/LICENSE.txt)                                       |
| [Seti UI](https://github.com/jesseweed/seti-ui)                             | commit `2d6c5e68b4ded73c92dac291845ee44e1182d511` | MIT                                               | [`extensions/theme-seti/icons/ThirdPartyNotices.txt`](extensions/theme-seti/icons/ThirdPartyNotices.txt) |

[Lobe Icons](https://github.com/lobehub/lobe-icons) supplies the Gemini, Grok,
and DeepSeek artwork under [MIT](licenses/LobeIcons.txt).
Ash normalizes the SVGs for the icon font.

The component-owned paths above are the canonical repository sources. Release packaging must copy their contents into the application license staging directory alongside this notice instead of maintaining duplicate source-controlled copies.

Transitive dependencies and third-party material distributed by Electron or
native runtimes remain governed by their own accompanying notices. Before a
release, the packaging pipeline must retain those upstream notices and verify
that this direct-dependency list still matches `package.json` and the
Rust components linked into the shipped `ash` executable.
