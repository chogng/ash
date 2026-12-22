# Microsoft MXC SDK

Ash 使用 `mxc-sdk = "=1.3.0"`。根清单的 `[patch.crates-io]` 固定兼容分支 `codex/ash-sdk-compat-1.3.0` 的提交 `81482d8ff953091ae7f5c563e3bf6e13c21b5248`。Cargo 与 Bazel 使用同一源码，来源由 lockfile 记录。本目录只保存许可证和补丁审查依据。

上游基线为官方 `6ed7dd96`，V1 typed API 的稳定 schema 为 `1.0.0`。见 [完整兼容差异](https://github.com/chogng/mxc/compare/6ed7dd96129b1acce9abcf612a353e5ef93cf20c...81482d8ff953091ae7f5c563e3bf6e13c21b5248)。升级时合入经过平台回归的官方提交，删除已被上游吸收的补丁，再更新 Ash 固定的 Git revision。

1.3.0 沿用上游的标准流分派、PSEC 路径校验、Bubblewrap 挂载规划与 Seatbelt 分区授权规则。兼容层保留严格准备、宿主指定执行路径、追加限制、前台中断和账户 ACL 接口。`prepare_restricted` 借用请求与宿主选项，返回独立的启动句柄。Windows Managed 网络仍拒绝缺少完整入站隔离的 PSEC 组合。

Linux 启动时，SDK 通过 `poll` 等待 Bubblewrap 报告子进程 PID。收到 PID 后，前 20 毫秒每 1 毫秒复核一次进程能力，此后按 10 毫秒间隔复核。只有确认能力已释放并完成网络配置后才放行命令。没有拒绝挂载项时，跳过为缺失拒绝路径准备覆盖挂载的基线探测。托管网络在写入就绪文件后通知宿主复查，只有文件和进程状态满足要求才放行。回收时先唤醒网络监视线程并检查故障，再用 pidfd 等待监督进程退出。无法使用 pidfd 时继续按原时限轮询。默认同步回收监督进程。宿主可通过 NetworkReaper 接管最终等待。SDK 仅在确认 PID 命名空间的初始进程已退出，且监督进程唯一的子进程已经进入内核退出流程时移交。该选项不参与请求序列化或策略标识计算。

## 必须保留的修正

| 修正                                                  | 保留原因与验证依据                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Seatbelt 文件、元数据、目录移动和 `fcntl` 边界        | 保持隐藏目录内的授权例外，固定可写根与受保护对象的祖先，拒绝通过只读描述符修改文件。由适配器库测试、`tests/macos.rs` 和 SDK profile 测试覆盖。                                                                                                                                          |
| Seatbelt Unix socket、环境与系统目录查询 | 私有 IPC 仅开放指定目录；持续路径规则通过 typed 限制交由 SDK 编译。保留完整环境和 `dirhelper` 查询，后代清理由上游进程标记机制承担。 |
| Bubblewrap 执行路径、会话和网络监控 | probe 与 spawn 使用同一宿主指定路径；管道模式只由启动器创建会话，命名空间初始进程留在可取消的进程组中；PTY 保留前台作业控制；退出观察在进程组清理和网络监控结束前保留 PID。挂载规划和地址族过滤采用上游实现；根目录授权后重建私有 `/dev`、`/proc`，随后仍应用更深路径限制。 |
| Unix 退出观察与 PTY 前台中断 | Bubblewrap 使用 `waitid(WNOWAIT)` 保留 PID 到最终回收；交互中断作用于终端当前前台作业。Seatbelt 使用新版上游进程标记清理。 |
| PSEC 的完整请求准备与错误类别                         | 在启动前确认本次策略可实施；缺能力允许 Ash 评估其他候选，系统 API 故障不能授权重选。严格 Managed 组合继续拒绝，启动失败不重跑。由 Windows 准备、执行服务和 PSEC 验收覆盖。                                                                                                              |
| Windows ACL 日志、授权范围和恢复                      | 账户后端仍使用 SDK ACL 实现；必须保持独立日志、严格恢复、遍历范围与原有继承标记。`ash-windows-sandbox` 的恢复测试和实机验收继续覆盖这一依赖。                                                                                                                                           |
| SOCKS 环境与 Windows 命令解释语义                     | 保持代理协议和空绕过变量；`cmd.exe /C` 的完整命令不能被普通参数转义破坏。由代理环境、Windows 命令与执行回归覆盖。                                                                                                                                                                       |
| Windows 资源 UTF-8、Unix 退出观察与工具链兼容 | 资源编译保留 UTF-8；`rustix` 提供非回收式退出观察；原子取消状态使用兼容上游最低 Rust 版本的 CAS 循环，避免 Ash 工具链弃用警告。 |
| SDK 的严格准备接口与句柄                              | `v1::prepare_restricted` 接受 typed 请求和宿主控制，禁止宿主 ACL 改动、锁定 Windows PSEC、选择受信 Bubblewrap，并组合 Seatbelt 拒绝规则。管道、PTY 和继承控制台直接委托官方引擎；兼容层不再重复选择后端或转换启动错误。公开前台中断、命令行及文件身份 helper。Ash 无需导入平台 runner、解析内部请求或生成 SDK 基础 profile。 |

以上修正保留当前行为，不扩大产品支持范围。Windows 账户后端通过 `v1::filesystem_acl` 使用 SDK 的 ACL 日志与恢复实现；产品代码不再导入 SDK 内部模型。

## 退出兼容 fork

官方发布版须包含上述隔离与清理修正，并提供等价的严格准备、宿主执行路径、追加限制和前台中断接口。届时移除根清单的 `mxc-sdk` patch 和安全来源豁免，更新 lockfile 与适配器，再运行同一组行为回归。不得通过启用 SDK 默认 fallback、放宽网络入站或丢弃持续路径规则来消除 override。

```sh
just verify ash-mxc-sandbox
just test ash-mxc-sandbox --test macos --test pty --locked -- --test-threads=1
just check ash-mxc-sandbox --target aarch64-unknown-linux-gnu --tests --locked
just check ash-mxc-sandbox --target x86_64-pc-windows-msvc --tests --locked
bazel build //crates/mxc-sandbox:mxc-sandbox --lockfile_mode=error
just dependencies
just dependency-security
```

SDK 自身测试在该固定 fork 的完整 checkout 中执行，例如 `just test mxc-sdk --manifest-path /path/to/mxc/src/Cargo.toml --lib profile_builder --profile test --locked`。Ash 根 workspace 不运行外部 dependency 的 dev-dependencies。真实 Windows/WSL 隔离使用 [适配器验证入口](../../crates/mxc-sandbox/README.md#验证) 和 [Windows 验收手册](../../docs/windows-sandbox-acceptance-runbook.md)，交叉编译不代表运行通过。
