# `ash-package-store`

> 状态：Current。本文拥有本 crate 的发布、选择、租约与清理契约；完整包的组装内容由 [`build`](../../build/README.md) 拥有，开发产物位置见 [`docs/build.md`](../../docs/build.md)。

`validate_package_identity` validates a complete immutable package and recomputes its `buildId` without publishing or changing selection. Installation hosts retain their own launcher layout.

1. `PackageStore::publish` 校验 `ash-package.json` 的完整文件摘要，并按版本、目标、JavaScript 运行时、构建配置和 `buildId` 发布 `packages/<version>/<build-id>`；编号清单是唯一选择记录，重复内容复用已有包。
2. `PackageLease` 和 `acquire_package_lease_for_executable` 让 `ash`、`ash-app-server`、`ash-app-server-daemon`、`ash-code-mode-host` 与 `ash-voice-host` 在存活期间持有共享 `.lease`；启动 daemon 的父进程持有租约直到子进程完成接管。清理固定保留当前包和一个回滚包，只删除可取得独占租约的旧包、孤立包与未提交清单。
3. 产品包由 Node/Python 组装器负责 staging；本 crate 不决定产品版本，也不读取可变指针。产品端只读取最新有效编号清单。修改清单格式、摘要算法或目录结构时必须同步更新构建端和 TypeScript/Python 读取端，并运行 `just test ash-package-store`、`pnpm --dir build test` 与 `python -B scripts/test-python.py`。

`installation` feature 复用同一存储安装 capability。`install_executable` 接收产品固定的上游单文件发布信息，验证 HTTPS、压缩大小和 SHA-256，限量解压 gzip 或只含目标可执行文件的 ZIP，然后为已验证字节生成同格式的不可变包。安装锁覆盖下载与发布；失败保留原选择，命中同一发布时离线复用。返回的 `InstalledExecutable` 带共享 lease，调用方必须持有到子进程退出。上游版本与来源选择属于能力提供者，不在存储中查询最新版。

## 智能体办公和数据分析工具

`installation` 功能下的 [tools](src/tools.rs) 只接受[随产品发布的清单](src/tool-releases.json)中的目标。归档由 [ash-agent-tools](https://github.com/chogng/ash-agent-tools) 构建，桌面打包与在线重装按相同的标签和目标平台选择 GitHub Release 附件。更新步骤见[构建说明](../../build/README.md#desktop-agent-tools)。升级 Python 次版本时同步调整 `bin/python3.13`。

- `capabilities/agent-node` 和 `capabilities/agent-python` 分别管理版本和停用标记。列举只查选择记录。尚未解包时诊断随附归档，解包后诊断和启动重新验证安装文件。每次调用持有共享租约直到结束。
- 首次调用从产品目录 `ash-resources/agent-tools/` 提取对应平台的固定归档。确认重新安装后只请求所选工具的一个 ZIP，流式写入临时文件，校验长度和 SHA-256 后再解包。每个 ZIP 最多 256 MiB，解包最多 2 GiB。发布前的失败保留原选择，修复保留停用状态。依赖或转换脚本变化同样会触发版本切换。
- Python 使用 `-I -B`，跳过 pip 和命令入口。Node 携带 [转换脚本](https://github.com/chogng/ash-agent-tools/blob/v0.1.3/office.mjs)、LibreOffice WASM、Zod、简体中文字体和字体许可。命令范围及平台差异见[设计说明](../../docs/design/agent-tool-runtimes.md)。
- 在桌面构建后，设置 `ASH_TEST_ARCHIVES` 为当前平台的 `ash-resources/agent-tools/` 或构建缓存 `.build/agent-tools/inputs/`。运行 `just test ash-package-store --features installation 'tools::' -- --include-ignored` 验证临时配置的首次解包和数据分析库。
