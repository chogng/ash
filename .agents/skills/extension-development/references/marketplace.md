# 独立插件与市场交付

## 从任务确定包的内容

先查目标仓库的 `AGENTS.md`、同类模板和当前版本，再查 Ash 接收该能力的代码。清单通过校验只能证明市场接受这种声明。要承诺用户可以使用，还需要核对安装后的能力发现、授权、激活和目标窗口的真实调用。

| 用户请求 | 设计与验收 |
| --- | --- |
| “按团队规范写一份周报” | 现有工具够用时发布独立 Skill。用普通聊天写作作反例，避免泛化触发。 |
| “上周和本周的交付日期在这份 Word 里分别是哪天？” | Word 插件提供只读工具和定位段落、表格的 Skill。读取用户选定的文件，续读沿用同一版本，文件变化后重新读取。无需账号，回答问题不写回。 |
| “只改本周的日期，给我一份 Word 副本” | 先辨别已保存的文件和会话绑定的草稿。文件写入、导出与回读分别找真实工具。草稿走 [Ash 绑定文档工具](../../../../src/ash/sessions/services/appTools/common/artifactTools.ts)，按最新修订修改唯一匹配处。只完成草稿修改时说明尚未导出。 |
| “连接 GitHub，列出我负责的 PR” | Connector 表达账号和连接状态，关联远程工具。核对服务、账号、授权范围和断开后的行为。查询不应取得写入权限。 |

市场卡片与日常操作写用户能完成的动作，例如「读取 Word 文档」「连接 GitHub」。仅在手动配置和诊断需要时解释 MCP。授权和安装详情要说清执行位置、运行依赖、可读写范围、网络目的地及数据是否会发给模型或第三方。

## 对齐市场声明与 Ash 实现

- 独立工作流用 `skill`，单独分发工具服务用 `mcp`。完整的 `plugin` 需有 `connector` 或 `mcp`，可附带 Skill。只含命令、语言、主题或编辑器贡献的包按实际扩展点选类型，不为进入插件分类添加空工具或连接器。
- 对照 [Ash 连接器装配](../../../../crates/ext/mcp/src/extension_packages.rs) 检查声明 ID 与能力 ID 是否相同。本地文档连接器声明 `authentication: "none"`，通过 `mcpServer` 绑定同包的实时编辑 stdio 服务，例如 `document-provider` 绑定 `word-live`。使用应用 ID（`word`、`excel` 或 `powerpoint`）作为连接器 ID 时，服务必须同名。账号连接器使用 `oauth`。有 `mcpServer` 时，按能力 ID 引用同包 HTTP MCP 服务，示例见扩展仓库的 GitHub 包。没有 `mcpServer` 时，先在 [App Server](../../../../crates/app-server/src/local.rs) 确认宿主为完整的 `marketplace:<包 ID>:connector:<能力 ID>` 注册了 OAuth Provider。仅填写 `provider` 或复制市场模板不会注册服务。
- 对照 [工具启动契约](../../../../crates/ext/mcp/src/extension_packages/contract.rs) 选择工具入口。根目录的 `plugin.json` 和 `mcp.json` 使用 Agent Plugins 1.0。HTTP 使用不含凭据的 HTTPS 地址。stdio 的 `command` 是包内可执行文件的相对路径，工作目录为包根，不能通过这条路径注入连接器凭据。不要假定宿主会自动补 Python、Node 或 shell。
- 自有 MCP 用简短的服务 ID 和小写动宾式工具名。按应用组织工具，例如 Word 的文档和文件操作共用 `word`，DOCX 仅描述文件格式。需要独立进程的 `word-files` 工具用 `_meta["ash/toolNamespace"]` 声明 `word`。连接管理只向宿主开放，实时读写按操作分别声明工具和参数。在 `tools/list` 声明 `read_document`，不要预加 `mcp_ash_word_` 或重复服务名。第三方服务保留上游工具名。按 [Agent 工具命名](../../agent-tool-development/SKILL.md#定义模型契约) 核对 Ash 暴露的名称，随包 Skill 使用宿主当前公布的名称。
- 为每个操作写清最小输入、数据来源、权限、输出依据、取消和失败结果。遇到版本冲突先重读，写入结果未知时先查目标再决定是否重试。Skill 只编排当前会话可用的能力，不能授予文件访问、创建编辑器绑定或改变工具白名单。

仅提供账号的包在详情中不显示服务器字段，也不自动提供工具。要用已登录账号执行操作时，需明确实际执行者、权限、凭据流向和断开后的行为。

## 维护与打包

1. 在独立的 `chogng/extensions` 检出中确认包 ID、来源、版本和发布记录。直接维护的插件使用 `src/plugins/<name>/<version>/plugin.json`。在 `extensions["io.github.chogng.extensions"]` 填写发布者和市场信息。发布工具自动发现 `mcp.json` 和随包 Skill，如 `skills/word/SKILL.md`。已发布版本保持不可变。
2. 已有上游或 Ash 同仓源码时，使用所属项目的打包器生成新版本。Ash 的声明式包用 `pnpm package:declarative <source> <output>`，独立编辑器程序用 `pnpm package:editor <source> <output> <target-platform>=<executable> ...`。输出指向源码目录外的新目录。核对生成的 `package/plugin.json` 和包内容，再按市场目录结构提交对应内容。带工具和 Skill 的构建示例见 [PDF Reading](../../../../extensions/pdf-viewer/ai/package.ts)，其启动器只适用于声明的平台。
3. 检查相对路径、许可、执行位、解释器、平台与离线条件。`uiTargets` 的 `ide` 和 `agents` 表示产品窗口，操作系统支持另行验证。新增版本时分别核对版本数、唯一包数、来源和类型，检查 `tools/marketplace-tool/src/validate_tests.rs` 中受影响的断言。新版本未必新增市场卡片。

## 市场图标

在市场扩展字段中用 `"icon": "assets/icon.svg"` 指定包内相对路径。品牌图标优先使用获准使用的原版 SVG，保留路径和比例，在 `assets/NOTICE.txt` 记录来源与必要声明。使用透明背景、正方形 `viewBox` 的静态 SVG，最多 64 KiB。使用简单路径、分组、矩形、圆形及十六进制颜色，避免脚本、样式、外部引用和动画。所有包类型都可声明，独立 Skill 也可引用 `skill/assets/` 下的 SVG。缺图时省略该字段。更新图标须新发版本，无需新增能力或客户端品牌映射。

核对签名图标与 ZIP 内文件一致。在 Ash 验证安装前浏览、安装后离线展示、同名异源隔离和坏图回退。发布前先部署能解析该字段的客户端。

## 发布前检查

在 `chogng/extensions` 根目录执行其格式、测试、Clippy 和 `cargo run --locked -p marketplace-tool -- validate .` 检查。按 [extension-tests](../../extension-tests/SKILL.md) 验证实际载荷和 Ash 消费端。涉及文件交付时区分预览、已保存、已导出和实际交付的结果。

市场仓库负责校验、签名和分发。Ash 管理安装状态、权限、激活与运行。仅在用户要求发布时执行发布，完成后再从目标源核对可发现的版本。
