# Sessions 对齐

修改 Sessions 代码时应用 [sessions](../../sessions/SKILL.md)。Sessions 可以复用 Workbench 与更低层的能力，Workbench 不得反向依赖 Sessions。

- 沿实际窗口或贡献入口核对运行环境、服务装配、窗口选择、布局和 Part。区分会话领域模型、管理服务和窗口状态，避免产生第二套 Session 类型、选择状态、布局状态或提供方入口。
- 已确认的 Sessions 产品策略留在 Sessions。共享工作台能力只承担通用机制。
- 根据改动选择 Sessions 定向测试。涉及窗口或布局时验证选择如何到达主视图、窗口如何释放资源，并检查导入方向。
