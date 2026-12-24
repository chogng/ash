# GitHub 消费者契约

本 crate 拥有 GitHub 领域类型、结构化错误、账号／grant 消费者契约，以及 `GitHub` 和问题报告消费者代理。它不执行 GitHub HTTP，不持有 OAuth、token 存储或刷新任务。

- [`extensions/github`](../../extensions/github/README.md) 是独立 Rust API Provider，拥有仓库、Issue、PR、评审、通知、托管设置和问题报告实现。
- [`extensions/github-authentication`](../../extensions/github-authentication/README.md) 拥有认证会话。需要账号的 API 调用使用它验证过的不可变授权引用。
- `IssueReader` 只读取仓库标签、Issue 列表和单条 Issue 详情。公开的 GitHub.com 仓库支持匿名读取，写入仍通过已授权的 `GitHub` 客户端完成。
- `provider.rs` 定义 `github.api.v2` 的 typed 请求／响应与 `GitHubProvider`；`GitHub` 代理向消费者暴露领域模型及取消语义，异步消费者直接等待所选 Provider 的响应。宿主在取消时通知扩展，并等待已发出的请求结束。结果不确定的写入不会自动重放。

App Server 只依赖本契约，产品组合通过公共扩展 SDK、监管器与安装目录中的 executable 接入 API Provider。默认 TUI 不加载 GitHub；缺失或停用的 Provider 不回退到另一套实现。详细功能与生命周期见扩展 README。
