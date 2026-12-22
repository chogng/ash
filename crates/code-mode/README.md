# Code Mode

Code Mode 继续在独立 Rust Host 中嵌入 V8，由 Rust 管理执行生命周期与中断；App、远程与 TUI 的 Code Mode 不依赖 Electron 或 Node。共享后端保留 Rust + V8 的目标分工见[运行时职责与 Ash 契约](../../docs/editor-extensions.md#运行时职责与-ash-契约)，扩展宿主与 Code Mode 分别拥有执行状态、权限和生命周期。

- 通过独立 Host 执行 JavaScript，客户端不链接 V8。
- 后端的 `CodeModeHost` 按需启动并复用一个进程；Desktop、Web、TUI 使用同一套后端实现。
- `CodeModeSession` 属于线程会话，持有 Host 会话和恢复快照；每次执行单独绑定工具权限、回合、通知和取消。
- 回合结束只终止该回合的执行；会话关闭清理会话；最后一个进程 owner 释放时停止并回收 Host。
- 默认启动当前程序同目录的 `ash-code-mode-host`；`ASH_CODE_MODE_HOST_BIN` 可指定路径。
- Host 退出使旧执行结果变为 Unknown；后续新执行可启动新 Host，并导入最后确认的共享值。不会重放旧代码或未确认的工具调用。
- `ash-code-mode-protocol` 定义通信数据、公共调用契约、共享值校验与输出限制。
- `ash-code-mode-runtime` 拥有 V8 执行和共享值存储。每个 cell 启动时共享已提交的快照，首次写入时复制。提交只合并本次写入和删除的键。
- `ash-v8-runtime` 统一锁定引擎版本、ICU、初始化和分配器；Code Mode 与 JS 扩展各有独立进程、执行状态和权限。
- 客户端只保留最后确认的恢复快照，不管理引擎内部的共享值写入。
- `exit()` 成功结束当前执行，保留退出前的输出和共享值写入；即使退出发生在 getter、值转换或 Promise 回调中，后续回调也不能输出、写存储、发通知或调用工具。

## 传输与容量

- stdio 协议版本为 3；长度前缀 JSON 使用 `HostFrame { requestId, message }`，请求和响应共用连接内编号，事件和工具完成消息的编号为空。
- 执行请求和通知的 `toolCallId`、嵌套调用的 `parentToolCallId` 都指向启动 cell 的工具调用。解码时拒绝空串和纯空白。每个 cell 单独分配 `runtimeToolCallId`，Core 用父调用 ID 和这个局部编号生成子调用的 `ToolCallId`。
- 单个请求错误只影响该请求；进程退出、协议错误或请求超时会终止连接、回收进程并取消该连接的工具调用。
- 握手和控制请求最多等待 5 秒；执行观察在请求的等待时间之外预留 5 秒通信时间。
- 单连接最多 128 个待回复请求、128 个工具回调任务，发送队列最多 128 帧且总计不超过 64 MiB。
- Host 最多同时保留 32 个会话、32 个未观察完毕的执行；每个会话最多 8 个执行，全部执行的堆预算合计不超过 512 MiB。
- 每个执行的默认堆预算为 64 MiB、输出为 4 MiB、运行时间为 120 秒；超出 Host 策略的会话限额会被拒绝。
- 堆预算是执行准入限制，不是整个进程的操作系统内存配额；关闭会话释放其容量。
- Host 只在有新提交时发送恢复快照，先发送快照，再发送对应的观察结果。并发提交可以共用一次快照。旧连接不能更新重启后的状态。
- Host 用一个线程转发嵌套工具调用。收到结果后，按 cell 和 `runtimeToolCallId` 交给原执行线程处理。取消时清理该 cell 的待回复调用，丢弃迟到或重复的结果。

## UI 插件进程

[`ash-plugin-host`](../plugin-host/src/lib.rs) 通过 `--ash-ui-plugin-process` 启动专用的 `ash-code-mode-host` 进程。调用方提供绝对路径和启动取消信号，并负责设定握手期限。普通 Code Mode 仍使用无参数入口。插件进程使用禁用 JIT 的 V8，每个实例有独立的模块状态，无法访问 Code Mode 的工具、共享值或全局函数。

插件进程先发送 `ash-ui-plugin-process/3` 就绪帧，随后双方按[插件协议](../plugin-host/src/protocol.rs)交换 JSON。双方共用的[帧格式](../plugin-host/src/framing.rs)采用 4 字节小端长度前缀，载荷上限为 1 MiB。初始化时实例编号必须严格递增。调用方通过调用编号匹配结果，异步调用可以先收到 `pending`，再由后续调用触发完成。收到 `closed` 后可用新编号创建替代实例。

每个进程最多保留 32 个实例。每个实例在[专属工作线程](../code-mode-runtime/src/ui/worker.rs)上运行，[V8 引擎](../code-mode-runtime/src/ui/engine.rs)的堆预算为 64 MiB。[调度器](../code-mode-runtime/src/ui/dispatcher.rs)按请求顺序安排执行，每次只运行一个实例的脚本，单次执行限时 100 毫秒。

每个实例最多有 8 个进行中的请求和 1024 个待完成的 Promise。脚本异常、超时或队列过载会关闭对应实例。V8 堆耗尽可能导致整个插件进程退出。关闭进程时，宿主回收进程树并保留最后 16 KiB 的标准错误输出，显示诊断前须处理不可信文本。
