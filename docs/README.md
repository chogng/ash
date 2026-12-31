# Developing Ash

For help using Ash, start with the [product guide](https://chogng.github.io/ash-docs/).
Developers building **on** Ash can [choose an extension point](https://chogng.github.io/ash-docs/docs/extensions/overview.html)
or [run a Mod](https://chogng.github.io/ash-docs/docs/extensions/first-mod.html). The guides below cover changes to Ash itself.

## Run and verify a change

1. Follow the [build guide](build.md#构建入口) to install the toolchain and initialize the checkout.
2. Run `just ash` for Desktop or `just ash-code` for the terminal. The
   [frontend guide](frontend.md#启动项目) distinguishes UI-only browser work
   from tests that need an App Server connection.
3. Select the smallest test that exercises the change in the [test guide](../test/README.md).
   Use [component fixtures](../test/componentFixtures/README.md) for individual
   controls and [agent evaluations](../test/agent-eval/README.md) for task outcomes.
4. Check [CI selection](../.github/workflows/README.md) before interpreting a
   skipped job. For distribution changes check [package layout](build.md#共享包布局与发布)
   and [product updates](product-updates.md).

## Trace a change across components

The [architecture guide](architecture.md#products-and-hosts) describes how
clients reach the shared backend. Start at the first observable failure.

| Symptom or change                              | First check                                                                                                        | Follow the boundary                                                                                                                                |
| ---------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A turn stalls or resumes incorrectly           | [Runtime](agent-runtime.md) and [Thread state](core.md)                                                            | [Context](core-context.md), [delegation](core-multi-agent.md), [session trace](chat-session-inspector.md)                                          |
| A command or tool is missing                   | [Commands](slash-commands.md) and [tool selection](tools/tools.md)                                                 | [Catalog](tools/tool-catalog.md), [validation](agent-tools-spec.md), [approval](permissions.md), [environment access](environment-access.md)       |
| A workflow stops before dispatch               | [Dispatch and receipts](workflows.md#dispatch-and-receipts)                                                        | [Team membership](teams.md), [acceptance checks](workflows.md#joint-acceptance), [schedules](workflows.md#scheduled-dispatch)                      |
| A preview differs from the expected commit     | [Turn selection](chat-session-inspector.md#选择文件预览和提交)                                                     | [Git publication](git.md#turn-commits), [transaction recovery](../crates/git/README.md#条件提交与恢复)                                             |
| A client sees stale results                    | [Frontend connection](app-server/frontend.md) or [Rust client](app-server/client.md)                               | [Protocol](protocol.md), [API](app-server/api.md), [server execution](../crates/app-server/README.md), [Rust components](rust-architecture.md)     |
| A model or account changes                     | [Provider binding](models/model-provider.md) and [login](login.md)                                                 | [Catalog refresh](models/models-manager.md), [request handling](models/model-client.md), [secrets](secrets.md)                                     |
| A workspace or editor loses state              | [Workbench](workbench.md) and [sessions](sessions.md)                                                              | [Editor](editor-architecture.md), [artifact storage](artifacts.md), [remote development](remote-development.md)                                    |
| A feature needs a resource link or snapshot    | [Link or Share](design/sharing.md#link-or-share)                                                                   | [Provider dispatch](design/sharing.md#provider-dispatch), [snapshot lifecycle](design/sharing.md#snapshot-lifecycle)                               |
| A feature needs to export a file               | [Export](design/export.md#when-to-offer-export)                                                                    | [Artifact formats](design/export.md#artifact-formats), [other contributions](design/export.md#other-contributions)                                 |
| A UI contribution appears in the wrong place   | [Chat](chat.md), [menus](menu-system.md), [settings](preferences-and-settings.md)                                  | [Desktop host](desktop-architecture.md), [browser services](browser-foundation.md), [styling](ui-styling-ownership.md), [themes](design-tokens.md) |
| A package loads but its feature is unavailable | [Extensions](editor-extensions.md) and [package permissions](plugins.md)                                           | [Skills](skills.md), [MCP](mcp.md), [connectors](connectors.md), [language servers](lsp.md), [Mods](design/agent-mods.md)                          |
| A window is slow or grows over time            | [Startup](desktop-startup.md), [loading](loading.md), [memory diagnostics](../crates/memory-diagnostics/README.md) | [Renderer measurements](research/ash-app-server-data-path-audit.md), [editor profiling](research/editor-pipeline-profile.md)                       |

## Maintain the evidence

Use the [documentation guidelines](../.github/instructions/documentation.instructions.md)
when behavior changes. The [backlog](../TODO.md) tracks open work. Check the [API guidelines](app-server/api-guidelines.md) before proposing
a protocol change. [Design proposals](design/) describe intended behavior.
[Research](research/) covers comparisons and audits. For past measurements,
compare the [build](archive/build-measurements.md) or
[startup](archive/desktop-startup-measurements.md) run with the same platform
and cache state. A path under `.build/` refers to the original test host.
