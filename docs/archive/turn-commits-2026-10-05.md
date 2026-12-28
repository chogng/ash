# Turn commit verification on macOS, 2026-10-05

These runs covered partial selections, two sessions sharing a repository,
conflicts, persistence and recovery. For current responsibilities, see
[Git publication](../git.md#turn-commits) and the
[turn ledger](../chat-session-inspector.md#选择文件预览和提交).

## 实际验证（2026-10-05，macOS）

| 验证入口                                                                                              | 实际结果                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `just verify ash-git`                                                                                 | 正常 check、87 项测试和 warning gate 通过；包含 stash / 内部引用图过滤与真实 Git 文件选择                                                         |
| `just verify ash-git`                                                                                 | 正常 check、10 项测试和 warning gate 通过；覆盖 checkout 各层保持、条件发布与恢复后外部分支推进                                                   |
| `just verify git-turn-changes`                                                                        | 正常 check、9 项测试和 warning gate 通过；覆盖归属、版本、证据、捕获完成与迟到刷新                                                                |
| `just verify ash-state`                                                                               | 正常 check、92 项测试和 warning gate 通过，1 项既有测试忽略；真实 Git / SQLite 覆盖部分提交、多轮、双 Session、冻结消息、请求重放、迁移与中断恢复 |
| `just verify worktree`                                                                                | 正常 check、20 项测试和 warning gate 通过                                                                                                         |
| `just verify ash-app-server-protocol`、`just generate-protocol`                                       | 协议生成完成；正常 check、88 项单测、1 项注册同步测试和 warning gate 通过                                                                         |
| `just verify ash-app-server --filter local_git_turn_changes_seal_and_commit_a_shell_turn_through_rpc` | 正常 check、真实 RPC 流程和 warning gate 通过；部分提交后丢弃剩余文件、删除执行目录并 GC 后仍可读历史、命令重放不重复提交                         |
| `pnpm run typecheck:protocol` / `typecheck:renderer`                                                  | strict TypeScript 检查通过                                                                                                                        |
| `pnpm build` / `prepare:backend`                                                                      | 正常 Renderer / Electron 构建和后端产品包构建通过                                                                                                 |
| 定向前端单测（6 个文件）                                                                              | 19 项通过；覆盖中英文文案、选择刷新、Session 切换、迟到响应、非默认分支预览操作与入口注册                                                         |
| Browser UI / Electron UI Playwright                                                                   | 各 1 项通过；真实后端场景按目标条件跳过，各 1 项，未计作通过                                                                                      |
| Electron + App Server Playwright                                                                      | 2 项通过；真实后端双 Session 分别预览提交、未选文件保留，使用最新后端产品包                                                                       |
| `just dependencies`                                                                                   | 218 个 workspace members 的依赖检查通过                                                                                                           |
| 文档与格式                                                                                            | 本次文档本地链接、Rust 改动格式与 `git diff --check` 通过                                                                                         |

Rust 验证使用 `ci-test` profile。Windows / Linux 产品运行未在本机验证；未运行整个 workspace 测试。
内部引用自动回收、行块级 Turn 选择、跨 Session 合并提交与跨仓库原子发布不属于本次已完成范围。
