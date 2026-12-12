# SDK 与宿主开发

先核对包清单、入口、注册、现有消费者和测试。新增包选择相同执行形态的实例，避免根据界面相似性照搬宿主接入。对照类型与实现检查当前能力。

| 当前实现形态 | 作者入口与起点 |
| --- | --- |
| 普通 TS/JS 扩展 | [`@ash/sdk`](../../../../sdk/typescript/README.md)、[`inspect`](../../../../examples/extensions/inspect/README.md)。依照包声明与授权选择宿主 |
| 可信 Browser 扩展及其隔离视图 | 同一个 TS SDK。图片 Provider 使用公开图像能力。内置截图归 Workbench |
| 独立 Rust Provider | [`sdk/rust`](../../../../sdk/rust/README.md)。使用公开能力契约和现有监管入口 |
| 已准入的 Rust 编辑器客户端 | [独立开发 SDK](../../../../sdk/docs/development.md)。`ash:editor/*` 只适用于该客户端契约，不能拿来替代普通扩展 SDK |

## SDK 足够就直接开发，缺少时补完整调用链

1. 对照公开类型、目标宿主的实际实现和真实消费者，确认方法、事件、权限与生命周期都可用。类型存在、manifest 声明、另一宿主的实现或内部服务可调用，都不能单独证明当前扩展可用。
2. 先判断插件能否用现有契约完成。扩展可自行完成的交互留在包内。不要为绕过 SDK 把整个功能移进 `src`，或添加内部导入、任意 IPC 和旧实现回退。
3. 确需开放能力时，同次完成真实调用者、公开类型/文档、现有 owner 的适配、边界校验与相关验证。有版本兼容影响时同步处理。类型通过而宿主不支持，不算完成。只扩展有调用方的操作，不顺手铺通用窗口、文件或授权框架。
4. 在跨进程/隔离视图边界显式构造契约字段。不要把内部配置、语言包或服务对象整体展开进消息。接收端可能严格拒绝额外字段。错误、取消与结果语义沿现有契约传播。

## 有界面或原生能力时

包内视图使用公开接口，宿主负责平台机制。界面设计使用 [design-philosophy](../../design-philosophy/SKILL.md) 与 [accessibility](../../accessibility/SKILL.md)。主题和布局分别使用 [ux-theming](../../ux-theming/SKILL.md)、[ux-css-layout](../../ux-css-layout/SKILL.md)，通过公开主题数据应用到包内，不引入宿主私有 CSS。

图片 Provider 的视图负责权限引导卡片、步骤、翻译和键盘替代操作。宿主负责独立窗口、当前应用身份、原生拖动和系统权限查询。即使依赖 Electron，业务界面也留在扩展内。不要承诺把自定义控件插入系统设置，或把特定 Provider 的阶段性动作泛化为所有扩展都可调用的原生窗口接口。

新增图标、字体、脚本等资源时，同时检查包的资源声明、编译输出和产品分发中的实际文件。开发目录能读取资源不证明打包后可读。清理逻辑覆盖交互关闭和 Provider 退役。有跨窗口监听、Blob URL、计时器或在途请求时按 [memory-leak-audit](../../memory-leak-audit/SKILL.md) 检查其生命周期。

## 构建与类型检查

按变更范围选择构建入口，产物加载和行为回归按 [extension-tests](../../extension-tests/SKILL.md) 验证。

| 目标 | 当前入口 |
| --- | --- |
| 独立 TS 作者包 | 保持 `@ash/sdk` 为外部依赖，执行包自己的构建与类型检查。以 `inspect` 为例，在包内安装依赖并运行 `npm run build` |
| 同仓 Browser 包与资源快照 | `pnpm prepare:extensions`。检查输出中的目标包、资源和诊断。编译器拒绝越过包边界的导入时，修正依赖或公开契约，不放宽规则 |
| 扩展宿主 TS 接入 | `pnpm typecheck:extensions`，并按改动检查 Main/Renderer。确认目标包源码是否被所选 tsconfig 覆盖。宿主类型检查不能代替包自己的类型检查 |
| 独立 Rust Provider/编辑器客户端 | [Rust 开发](../../rust-development/SKILL.md)及对应 SDK 的 build/check/debug 路径。不要为普通 TS 包要求 Rust 工具链 |
