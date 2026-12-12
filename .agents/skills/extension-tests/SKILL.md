---
name: extension-tests
description: 测试或验收 Ash 内置扩展、本地扩展和市场插件。适用于“测试一下 GitHub 扩展”、验证插件升级或撤权、排查安装后未生效或工具不可用。仅运行指定单测或日常使用插件时跳过。
---

# Ash 扩展测试

先确定用户要在哪个窗口完成什么操作，以及如何独立核对结果。排查问题时先跑最小复现场景。整包验收时，覆盖实际声明的能力和支持的生命周期。已有结果仍覆盖当前代码、产物和环境时可以复用。

## 确认 Ash 加载了目标包

使用隔离的测试 profile 和临时工作区。对照清单、安装记录与运行时，核对来源、完整包 ID、版本、目标窗口和可取得的摘要或资源内容。同名包要追到实际执行者。例如内置 `ash.github` 和市场 `marketplace/github` 都能提供 `github-workflow`。

| 来源 | 如何加载和核对 |
| --- | --- |
| 随 Ash 分发 | 同仓 Browser 包用 `pnpm prepare:extensions` 检查资源快照。Desktop 前端与后端运行时可能携带不同版本。内置清单变更后用 `pnpm prepare:backend` 和 `pnpm build` 刷新，再启动新实例。`pnpm run smoketest` 和 `pnpm scenario` 已包含这两步。 |
| 扩展开发项目 | 按[开发窗口用例](../../../test/smoke/areas/windows/extension-development.spec.ts)运行 `ash.extensionDevelopment.validate`，再用 `ash.extensionDevelopment.run` 打开目标窗口。临时 profile 中的结果只覆盖开发模式。 |
| 本地安装包 | 在授权工作区内准备含 `.ash-plugin/plugin.json` 的包。按[本地安装用例](../../../test/smoke/areas/chat/extensions.spec.ts)执行 `ash.extensions.installLocal`，输入包目录的相对路径。安装会复制文件，源码变化后重新构建并安装。排查未生效时，按 [App Server 测试](../../../crates/app-server/src/server/plugin_operations_tests.rs)用 `plugin/installLocal` 返回的摘要在 `plugin/list` 定位目标包，检查 `enabled`、`granted`、`effective` 和 `revoked`。 |
| 市场包 | schema 2 提交目录走签名分发。用签名测试源或已发布源在 Ash 发现并安装指定版本，参考[签名编辑器包用例](../../../test/smoke/areas/sessions/sessions-docs-extension.spec.ts)。缺少对应源时继续验证包内容，标明市场安装未验证。不要用本地安装替代、绕过签名或修改生产信任根。 |

## 选择能证明结果的测试

按 [unit-tests](../unit-tests/SKILL.md) 选择目标包的测试。例如用 `pnpm test:unit --runGlob 'extensions/json-language-features/test/**/*.test.js' --plan` 预览文件，去掉 `--plan` 才执行。[`pnpm test:extensions`](../../../test/unit/extensions.ts) 选择宿主契约测试，不包含 `extensions/<包>/test/`。独立包使用所属仓库的构建与测试入口。

产品回归按 [smoke-tests](../smoke-tests/SKILL.md) 选择与声明平台相符的项目。安装、授权和工具调用使用连接 App Server 的项目。一次性原生交互按 [validate-ui-scenario](../validate-ui-scenario/SKILL.md) 验证，涉及真实键盘焦点时使用 `--active-window`。

例如，先在 Ash 根目录确认内置 GitHub 用例的选择范围。

```bash
pnpm run smoketest-no-compile test/smoke/areas/sessions/sessions-customize.spec.ts --grep 'GitHub starts enabled' --list
```

去掉 `--list` 执行。构建产物未准备或已过期时改用 `pnpm run smoketest`。这条[回归用例](../../../test/smoke/areas/sessions/sessions-customize.spec.ts)检查插件详情、工具权限和重启后的禁用状态。要确认能读取 PR，还需在授权的测试仓库调用相应工具，核对返回的仓库、PR 编号和标题。原生 GitHub 工具和 GitHub MCP 分别验证账号授权和调用来源。

## 从用户操作验证能力

| 声明的能力 | 在目标窗口核对的结果 |
| --- | --- |
| Skill | 在独立会话中分别测试应触发的请求和相近的反例。例如“查测试仓库中 PR 17 的检查结果”应触发 GitHub 工作流，“只润色以下 PR 描述”应只用提供的文本。检查实际加载的技能来源、资源、工具调用和最终结果。显式指定技能或模拟模型选择不能证明自然语言自动触发。 |
| Connector | 分别验证未连接、授权拒绝、连接、断开和撤权。仅提供账号时检查连接状态和作用域。绑定工具时用只读操作验证账号和权限，断开后重试受保护调用。 |
| MCP | 对 stdio 从实际包根按声明启动，核对初始化、工具列表、调用、错误输入和断开。手动用解释器启动只能证明脚本可运行。再由 Ash 发现和调用目标工具，核对结果与测试数据。 |
| 命令、语言和主题 | 运行命令、打开匹配的文件或切换主题，核对返回值、语言服务结果或渲染样式。例如向 [`ash.example.inspect`](../../../examples/extensions/inspect/extension.ts) 传入授权目录内的文件路径，核对返回已保存内容，再验证越界读取被拒绝。 |
| 窗口和视图 | 用 Playwright 断言首次打开、关闭、重开、键盘操作、焦点恢复与资源释放。界面改动覆盖受影响的浅色、深色、高对比主题和至少一种非默认语言。 |
| Provider 与原生能力 | 通过产品实际启动入口验证按需注册、调用、拒绝、不支持、取消及崩溃恢复。仅在支持的客户端比较 App、远程与 TUI 的结果和错误。系统操作可在边界模拟，分别记录扩展请求、原生调用和系统实际结果。 |

## 验证状态变化和隔离

- 在首次安装、启用和授权各阶段尝试同一操作，检查何时真正可用。重启同一测试 profile 后复查显式设置。升级时核对新版本和摘要，确认旧实例失效。停用、撤权或卸载后检查新请求、已有会话和在途任务，确认旧授权不能继续使用。
- 共享 Provider 通过产品的 profile 和目录入口打开两个窗口。关闭发起窗口，确认其交互释放，另一窗口仍能使用共享状态。认证变更覆盖登出与刷新并发，参考[GitHub 认证用例](../../../test/smoke/areas/github/githubAuthentication.spec.ts)。仅给两个代理传入同一实例无法验证产品的共享范围。
- 修改市场连接器装配时，按[混装用例](../../../crates/ext/mcp/src/extension_packages_tests.rs)覆盖启动、刷新、修复和卸载。将正常包与声明无效、缺少服务、认证方式不支持或文件损坏的包混装。检查 `connector/list` 的 `packageIssues` 只标记异常包，正常账号和独立工具仍可用，受保护工具不会脱离故障包单独出现。整个存储读取失败时应保留错误。

只在授权的测试目标上验证写入，回读核对实际变化。结果未知时先查目标，避免重复提交。结束后清理本次创建的测试状态。

## 报告结果

先说明用户任务能否完成，附包身份、目标环境、实际运行的命令和关键断言。区分真实通过、模拟覆盖、失败和未验证。失败时给出最早偏离预期的步骤和复现条件。若只列出了测试、通过了市场校验或看到了安装记录，就把实际调用标为未验证。
