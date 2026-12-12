---
name: extension-development
description: Design, implement or review Ash extensions and marketplace plugins. Use for plugin design, Skill, MCP or Connector selection, cross-repository packaging, core and Provider ownership, authentication, App and TUI reuse, SDK gaps, runtime boundaries and self-hosted validation. Skip routine installation and use of existing extensions.
---

# Ash 扩展设计与开发

先明确用户要完成的任务。讨论设计时，给出推荐方案、已知限制和验收方法。用户要求实现时，沿真实调用链开发并验证。

## 确定用户能做什么

用一条真实请求和一条相近的反例界定触发范围。找出输入来自哪里、谁能修改它、结果如何核验。检查目标窗口、已有工具、扩展声明、注册与调用方。把「用户操作 → 公开能力 → 实际执行者 → 可观察结果」串起来，标明哪一步缺少支持。

| 需求 | 设计选择 |
| --- | --- |
| 教智能体使用已有工具完成工作流 | Skill 可以独立交付，也可随插件分发。 |
| 提供可重复调用的领域操作 | 优先复用已有能力。需要独立工具服务时评估 MCP。 |
| 让用户连接账号、选择服务或断开连接 | 用 Connector 表达连接关系，核对实际认证与工具绑定。用户只需理解操作、授权和数据去向。 |
| 增加编辑器命令、视图、语言支持或原生交互 | 查已有扩展点、声明式贡献与公开 SDK。仅为真实缺口增加宿主契约。 |

先确定产品行为，再组合能力、选择包类型。例如 Docs 用读取工具和 Skill 核对本地 Word 文件，无需账号。查询私有 GitHub 仓库的 PR 则需要连接账号，明确可访问的仓库和操作。

## 确认源码归属

修改前在各目标仓库核对 `git remote get-url origin`、`git status --short`、适用的仓库指令和现有包。不要仅凭目录名判断仓库。

- **独立插件**直接在维护它的仓库开发。例如 Docs 的清单、版本化文件、随包的 `$docs` 和测试都在 `chogng/extensions` 维护。用 Ash 联调，无需先在 Ash 建一个同名源码目录再搬走。
- **Ash 同仓扩展**保留在 [`extensions/`](../../../extensions)。已有独立上游的包也保留原源码位置。需要上市场时，从唯一源码构建版本化交付物，避免两处手工同步。
- **宿主与开发流程**留在 Ash。安装、授权、能力调度、SDK 和生命周期按各自职责修改。仅在插件有实际调用方且公开契约不足时跨仓补齐，分开验证宿主与插件。

## 按当前问题深入

- 设计市场插件、连接器、随包工作流或跨仓发布时，按[市场包设计与验证](references/marketplace.md)核对 Ash 真正支持的组合、包结构与交付条件。
- 决定功能归属、拆出核心能力、改变认证、运行时或多窗口状态时，按[扩展架构与宿主边界](references/architecture.md)确定状态归属、作用域和退役行为。仅审查架构时可在这里给出结论。
- 实现 TS/JS、Rust Provider、编辑器扩展或补充公开接口时，按[SDK 与宿主开发](references/sdk.md)选择入口、构建包并在 Ash 自身验证。

## 验证实际交付路径

本地安装入口 `plugin/installLocal` 接受授权工作区内带 `.ash-plugin/plugin.json` 的包，见[实际安装测试](../../../crates/app-server/src/server/plugin_operations_tests.rs)。安装后分别启用和授权。修改源码后重新构建并安装，核对加载的版本和摘要，不能假定热重载。市场的 schema 2 提交目录走签名分发和市场安装链路，不能直接用本地入口验证。

交付时按本次范围说明源码所在仓库、宿主增量和验证边界。区分载荷测试、市场校验、Ash 安装运行、自然语言触发和实际发布。只改技能时检查格式、链接、触发示例和命令出处。
