# Base 对齐

- 核对工具、集合、生命周期对象和 UI 基础部件的跨领域调用方。Base 不依赖服务，也不承载编辑器、工作台或产品策略。不能为了保留文件而把领域逻辑抽象成通用 API。
- 区分 `common`、`browser`、`node` 和 `electron-*`。检查间接依赖，避免环境能力进入纯 JavaScript 工具。
- 对 `browser/ui` 中的 `ScrollableElement`、Scrollbar 或 Widget，区分部件管理的节点与调用方传入的节点。核对谁拥有滚动状态、尺寸来源和监听器，不能因名称一致搬入上游包装层级。
- 按运行环境选择 `base/test/common`、`base/test/browser` 或 `base/test/node` 测试。涉及共享部件时也验证受影响的实际消费路径。
