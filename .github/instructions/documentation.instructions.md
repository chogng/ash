---
description: Ash documentation purpose, placement, sources, writing and validation.
applyTo: "**/*.md"
---

# 文档写作规范

## Audience

[ash-docs](https://github.com/chogng/ash-docs/blob/main/CONTRIBUTING.md#choose-the-reader)
owns workflows for users and extension authors. This checkout owns implementation
contracts, source examples, build steps and validation evidence. Link the two
where a task crosses that boundary. The [change record](../../docs/templates/change.md)
is optional for work that needs a separate acceptance history.

## 内容与位置

- 常驻文档按领域或功能命名，文件名和标题表达稳定主题；架构、协议等词仅在说明阅读用途时保留。研究、审计、验收、规范和模板等独立用途可明确标识，不用实施批次、迁移进度或无信息增量的“设计／方案”命名功能说明。
- 优先更新现有文档；只有独立阅读用途才新增或拆分文件。不因已有目录形式不同而搬迁，重组须由任务明确要求。
- 未另行规定时，文档放在所属项目的 `docs/`；跨项目内容归明确负责方，没有单一负责方时放在根 `docs/`。
- 不要求每个目录或 crate 都有 README，也不强制建立 `spec/`、`design/`、`changes/` 目录。
- API 用法、调用约束和示例随接口定义维护，Rust 使用 rustdoc。已有协议或 schema 生成链路时，从源定义生成字段和类型，不在 README 手工维护完整接口副本。

## 更新与核对

- 区分行为要求、当前实现、未来计划和验证结果；标明未实现或未验证内容，以及影响结论的适用平台、范围或版本。
- 文档与实现不一致时，核实是实现缺陷、文档过时还是未完成设计；不把当前实现直接改成要求，也不把目标写成已有能力。
- 行为、接口、职责或用法变化时，修正受影响正文、摘要和入口，不以追加说明代替更新过时内容。
- 移动、拆分或删除文档时修正引用和导航，保留仍有用途的要求、设计理由和历史证据。
- 检查修改范围内的 Markdown 结构、相对链接和锚点，运行 `git diff --check` 及适用文档检查；修改可执行示例或生成内容时运行对应验证。
