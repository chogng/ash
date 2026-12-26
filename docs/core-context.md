# 上下文系统

> 状态：核心纵向切片已实现。`ContextInput`、纯规划器、`ContextPlan`、每个已加载 Thread 的
> `ContextManager`、持久化 checkpoint、预算压缩、供应商溢出恢复和 `ContextAssembler` 已接入
> `TurnExecutor`。Skill 正文通过通用 `TurnInputContributor` 在 invocation safe point 注入；
> `ash-context-engine` 提供通用预算和边界判定。Core 根据已提交响应的 usage 增量估算后续输入，
> 接近压力线时按连接能力调用远程预检。产品接入的未知窗口必须配置后才能执行。
>
> Core 总体边界：[`core.md`](core.md)
> Canonical Thread/Turn/Item contract：[`protocol.md`](protocol.md)
> [扩展注册与生命周期](../crates/docs/extensions.md#注册与生命周期)
> 多 Agent context inheritance：[`core-multi-agent.md`](core-multi-agent.md)
> 共享提示词资产契约：[`ash-prompts`](../crates/prompts/docs/agent-instructions.md#共享提示词与插值)
> 预算与 token 计量实现：[`ash-context-engine`](../crates/context-engine/README.md)

## 快速理解

上下文系统决定某一次模型调用能看到哪些信息；它从可持久化历史生成模型输入，但不能成为第二份
对话历史。

| 读者首先会问                         | 直接答案                                                         | 深入阅读                                        |
| ------------------------------------ | ---------------------------------------------------------------- | ----------------------------------------------- |
| Thread 历史就是模型上下文吗？        | 不是；历史是权威事实，上下文是按预算选择出的派生窗口             | [权威与派生关系](#3-权威与派生关系)             |
| 多个 Thread 会共享上下文吗？         | 不会；每个 Thread 有独立的 `ContextManager`、窗口和压缩检查点    | [为什么不放进 Session](#2-为什么不放进-session) |
| 一次模型调用使用什么？               | 使用不可变的 `ContextPlan`，再由 `ContextAssembler` 组装请求     | [数据模型](#4-数据模型)                         |
| 超出模型预算或供应商实际窗口怎么办？ | 已知预算先规划压缩；供应商仍报溢出时持久化压缩旧历史并只重试一次 | [上下文预算](#7-上下文预算)、[压缩](#8-压缩)    |
| 自动压缩可以选择什么方式？           | 默认分层摘要，长任务可选择预留缓冲、保存进度后换窗口             | [两种自动压缩方式](#两种自动压缩方式)           |
| 模型或配置变化会污染旧窗口吗？       | 不会静默复用；相关 revision 变化会使派生状态失效并重建           | [供应商变更](#9-上下文窗口与供应商变更)         |

## 1. 结论

Ash 长期必须区分四个概念：

```text
Thread history
  durable authority

ContextManager
  per-loaded-Thread 的可重建上下文协调状态

ContextPlan
  一次 model invocation 的不可变选择结果

ContextAssembler
  ContextPlan → provider-neutral ModelRequest 的纯组装
```

上下文不是 Session 级对象。每个 Thread 有独立 history、sequence、context window、compaction
checkpoint 和 ContextManager。父子 Agent、fork Thread 或 side conversation 都不能共享可变
ContextManager。

Side Chat 从已固定的源历史前缀恢复引用边界，普通 fork 会保留已有边界。Core 在首条本分支消息前插入
边界，Guardian 将源分支的用户消息、回答、审批和目标作为参考证据。压缩输入标明引用 Turn 和源摘要，
重启后的模型请求沿用同一历史边界。

App Server 在执行目标所属宿主解析 Session 的目录绑定、审批默认值和自动取材范围。Chat 默认无工作区，省略审批模式时使用 Manual，自动取材限于个人指令、获准自动读取的个人记忆和个人配置的技能。Code 创建时需要选定执行目录，省略审批模式时使用后端配置，还可使用获准的工作区指令、环境、技能目录及工作区记忆。未记录归属的旧会话沿用现有默认值。自动注入的权限说明遵循同一范围，并保留当前 Session 和 Thread 明确获得的授权。显式输入和工具操作按各自的授权契约处理。Core 共用预算、压缩和组装逻辑，压缩只读取当前 Thread 的持久上下文。

ContextManager 也不能成为第二份 canonical history。它允许保存 cache、baseline、token estimate
和当前 window revision，但所有影响未来 prompt 的事实必须能够从 durable Thread history、
checkpoint、context seed 与 policy snapshot 重建。

## 2. 为什么不放进 Session

Ash 的 `Session` 是多个 Thread 的产品容器，只拥有 membership、lineage、shared defaults 和
lifecycle。若 Session 持有 context，会产生无法接受的问题：

- 多个 Thread 竞争同一 history/window；
- child Agent 看到 parent 或 sibling 的未授权内容；
- 一个 Thread 的 compaction 改变另一个 Thread；
- provider/model 切换无法按 Thread safe point 生效；
- Session lock 被 model/context I/O 放大；
- Thread 无法独立恢复、并行和回收。

其他代码库中名为 `Session` 的对象可能实际代表一条 conversation/thread 的加载实例。Ash 必须
按领域语义映射，不能按目录或类型名照搬。

## 3. 权威与派生关系

```text
Session event stream
  └─ membership / lineage / defaults

Thread event stream
  ├─ Turns / Items / Tool Calls / Tool Results
  ├─ interactions / Agent deliveries
  ├─ compaction checkpoints
  └─ context seed references
          │
          ▼ reduce
    durable ThreadSnapshot
          │
          ▼ derive
      ContextManager
          │
          ▼ prepare
       ContextPlan
          │
          ▼ assemble
       ModelRequest
```

规则：

- event stream 是 authority；
- `ThreadSnapshot` 是可重建 projection；
- `ContextManager` 是进程内可重建派生状态；
- `ContextPlan` 只属于一次 invocation；
- provider cache 是可丢弃优化；
- compaction summary 是带 provenance 的 durable 派生 artifact，不替代原始事件。

## 4. 数据模型

以下类型表达当前规划语义；`ContextBudget` 由通用 `ash-context-engine` 提供，其余选择模型仍由
Core 内部拥有。live Config、provider client 和 mutable manager 都不会进入不可变规划输入。

### 4.1 ContextInput

```rust
struct ContextInput {
    policy: ContextCompactionPolicy,
    source_thread_sequence: u64,
    current_turn_id: TurnId,
    instructions: Vec<InstructionFragment>,
    evidence: Vec<ContextEvidence>,
    items: Vec<ThreadItem>,
    checkpoints: Vec<ContextCheckpoint>,
    terminal_turns: BTreeSet<TurnId>,
    item_sequences: BTreeMap<ItemId, u64>,
    tools: Arc<Vec<ToolDefinition>>,
    budget: ContextBudget,
}
```

`ContextInput` 是一次 prepare 操作看到的完整不可变输入。它不得包含 live config manager、
credential store、provider client 或可变 Session history。

### 4.2 ContextPlan

```rust
struct ContextPlan {
    source_thread_sequence: u64,
    instructions: Vec<InstructionFragment>,
    omitted_instructions: Vec<OmittedInstruction>,
    checkpoint: Option<ContextCheckpoint>,
    selected_items: Vec<ThreadItem>,
    tools: Arc<Vec<ToolDefinition>>,
    budget: ContextBudgetReport,
}
```

ContextPlan 必须可诊断：

- 从哪个 Thread sequence 派生；
- 选中了什么；
- 省略了什么以及原因；
- token 预算如何分配；
- 使用了哪个 checkpoint。

模型选择冻结在同一次 `ModelInvocationSnapshot`；压缩策略冻结在该 Turn 的 `StartTurn` command receipt，审批策略版本和 Skill 激活来源冻结在 durable Turn，
不复制进 `ContextPlan`。

[`ash-context-fragments`](../crates/context-fragments/src/lib.rs) 共享片段正文、来源、保留策略和
`ContextEvidence`。扩展 API 将 `PromptFragment` 绑定到扩展可请求的层。Core 校验扩展贡献的正文与
来源，将层映射到组装位置并按预算选择片段。

Skill runtime 根据 durable activation 贡献 Skill 片段或 catalog metadata。模型通过普通
Tool Call/Result 按需读取 Skill 正文。catalog generation、`$` 选择入口和 activation reason 不进入
模型可见 Skill 正文。Registry 从注册项绑定贡献者身份，Core 只为选入请求的 Skill runtime 片段写入
Skill 加载记录。

`ContextPlan` 供 Core 内部使用，测试和诊断可以读取其只读视图。

### 工具目录的共享与调用隔离

`ModelToolCatalogSnapshot` 将一次调用选择的工具定义与准确 generation 的 binder 绑定。
执行步骤、`PrepareModelInvocationRequest`、`ContextInput` 和 `ContextPlan` 共享同一份
`Arc<Vec<ToolDefinition>>`；Handoff 为预算克隆输入时也共享这些只读定义。模型描述、工具范围
过滤和 Core 附加工具使用 copy-on-write，不能改变已准备调用的 schema 或权限。Code Mode
给目录附加原 generation 的 binder 时直接消费目录，不再复制定义。

`ContextAssembler` 在生成拥有独立数据的 `ModelRequest` 时复制一次定义。Code Mode 的模型
措辞投影仍独立于嵌套执行使用的工具原始定义。共享仅限同一冻结目录，不缓存动态过滤结果，
也不跨配置热更复用旧权限。来源、顺序、schema、每次调用的描述及预算结果保持原语义。

显式运行分配基准：

```sh
just test ash-core tool_schema_copy_benchmark --features code-mode -- --ignored --nocapture --test-threads=1
```

基准从已冻结目录开始，使用生产调用准备、规划和组装路径，覆盖 16／128 个工具、1／8 KiB
schema 与普通／Handoff 六组输入；每组预热 10 次、采样 40 次，每个样本连续准备四个请求。
测试专用 [allocation-counter](https://docs.rs/allocation-counter/0.8.1/allocation_counter/) 记录当前线程的
累计分配及区间峰值，计时包含分配计数开销，不包含目录生成、最终 JSON 序列化、网络或模型推理。

Windows x64、Rust 1.98.0、相同 `ci-test`／`code-mode` 配置的前后样本中，128 个工具、每个
schema 约 8 KiB 时，普通准备累计分配为 38,659,740 → 19,846,596 B，Handoff 为
45,028,036 → 19,943,844 B；区间峰值分别为 4,779,636 → 1,616,148 B 与
6,371,710 → 1,616,148 B。六组最终请求的序列化 SHA-256 均相同。原始样本、构建来源与
验证入口在 `.build/tool-schema-copy-20261022/`；这些局部数据不代表进程 RSS 或整个 Desktop 的加速比例。

### 4.3 ContextManager 状态

```rust
struct ContextManager {
    observed_thread_sequence: u64,
}
```

首版 manager 只拒绝倒退的 Thread sequence，然后调用纯规划器；它没有 cache、reference baseline
或 token estimate。未来增加的派生字段仍必须可丢失。若某个字段丢失会改变恢复后的语义，它就
不应只存在 ContextManager 中，而应先成为 durable fact。

## 5. 组件职责

### 5.1 ContextManager

负责：

- 检查 Thread/policy/model revision；
- 选择 context window 与有效 checkpoint；
- 组织 instruction、seed、history、Tool Result 和 Agent result；
- 调用纯 budget/selection planner；
- 决定是否需要 compaction；
- 管理 reference baseline 与 cache invalidation；
- 生成 `ContextPlan` 或明确的 `ContextPreparation` outcome。

不负责：

- 写 Thread store；
- 直接修改 Thread projection；
- 持有 provider client；
- 读取 live Config/MCP/Skill manager；
- 将未经验证的 memory 自动注入；
- 直接执行 summary model；
- 跨 Thread 读取另一个 live ContextManager。

### 5.2 ContextPlanner

选择和预算算法应保持纯函数：

```text
ContextInput + ContextPolicy
  → Ready(ContextPlan)
  | NeedsCompaction(CompactionPlan)
  | ContextError
```

把 planner 保持为纯函数可以独立验证 放置顺序、budget、Tool pairing、checkpoint selection 和
determinism。`ContextManager` 只协调生命周期与缓存。

### 5.3 ContextAssembler

只负责：

- 将 resolved instructions 写入 canonical request；
- 将 selected Item 转成 provider-neutral `InputItem`；
- 保持 Tool Call/Tool Result 配对与顺序；
- 应用已经确定的 tools、tool choice 和 output limit；
- 拒绝损坏 JSON、悬空引用和不支持的 canonical shape。

它不重新选择历史、不决定 compaction，也不读取 ThreadController。

当前 `ContextAssembler` 只接受 `ContextPlan`；Thread snapshot 的读取和选择由
ContextManager/Planner 完成。

### 5.4 通用预算引擎

[`ash-context-engine`](../crates/context-engine/README.md) 只拥有模型无关的预算数学和 token 计量
结果：它区分普通请求的压缩压力线与模型硬窗口，接受精确的远程预检结果或带保守
记账余量的估算，并返回 `Fits`、`NeedsCompaction` 或 `ExceedsContextWindow`。

它不读取 Thread、不选择历史、不执行 provider 请求，也不消费响应 usage。Core planner 使用它解析
预算边界，仍拥有 指令放置顺序、完整语义单元选择和 compaction outcome。provider adapter
只负责产生与所选模型匹配的计量结果，不能拥有另一套预算公式。

### 5.5 提示词所有权与组装

提示词按功能归属：`model-provider-info/models/<provider>.json` 保存模型规格，并通过 `model_messages` 声明[模型提示词](../crates/model-provider-info/README.md#模型提示词)，`ash-models-manager` 按准确身份选择并冻结；未登记模型的基础正文来自 `prompts/templates/agent/base_prompt.md`。Goal 提示归 `ext/goal`，动态上下文由对应贡献者提供，`ash-guardian-reviewer` 拥有与动作授权 response schema 绑定的审查提示词，Skill、扩展和工具描述由各能力 crate 拥有。[`ash-prompts`](../crates/prompts/docs/agent-instructions.md#共享提示词与插值) 提供共享资产与冻结契约，并拥有 context compaction、审查目标与续接模板；代码审查与 Advisor 的角色正文归 `ash-agent-roles`。

App Server 在接受普通 Turn 前把 `ash-models-manager` 的基础 instructions 冻结为 durable `TurnInstructions`，review Turn 则冻结 `agent-roles/assets/reviewer.md` 的正文与定义摘要 并标记 `TurnKind::Review`。`$create-instructions` 使用通用 Skill 激活流程创建指令文件。Core 不在 invocation 时重新读取模型配置；它把 Turn 快照连同 User、Directory、Goal、Skill 与扩展 fragment 按 instruction layer、放置顺序、budget 和 provenance 组装成最终 request。User Instructions 位于 Directory 之前，两者作为 user-role 指令进入首条输入消息，不进入 system body。Core 从本 Turn 成功的 `read_file` / `read_instruction` 调用提供路径，App Server 确认目录归属后做 Contextual 匹配，并按准确指令文件读取路径加载 OnDemand 正文。写入工具提交后，由 host 在执行前校验目标路径的规则；缺少规则以工具错误返回模型，不能用同一批调用中新读到的规则直接执行写入。Review Turn 跳过 active Goal 注入与 Goal continuation。历史旧 Turn 可以读取为缺少快照，但不能以临时查询或默认文本继续执行。

当前 assembler 会把同一 Turn 中相邻的 `UserMessage` / `UserImage` 按 durable 顺序合并成一个
provider-neutral user `Message`，分别映射为 `ContentPart::Text` 与
`ContentPart::ImageUrl`。图片内容在 Turn 接受阶段已经由 Core 校验；provider adapter 只负责
转换为各自的 URL/base64 image block。

## 6. 上下文组织

### 6.1 逻辑层次

当前 instruction fragment 使用以下放置顺序；它不代表语义权威或工具权限：

```text
1. System
2. Product
3. User
4. Directory
5. Skill
6. Turn（本次调用上下文）
```

验证过的 checkpoint 随后替代其覆盖的历史前缀，未覆盖 tail、Tool Call/Result 和当前 Turn 输入
保持 durable 顺序。Session defaults、Agent role/seed 和 reference resources 尚未接入；接入时必须
增加明确 layer/retention/provenance，而不能依赖字符串拼接顺序。Provider adapter 只能做 wire
映射，不能改变 Core 已解析的放置顺序与消息角色。

### 6.2 指令优先级

Core 的 `InstructionPlacement` 只决定请求位置；`InstructionRetention` 独立决定预算保留。
用户和目录文件以独立 `HarnessInstruction` 进入 Core，保留来源路径、正文 SHA-256、scope、root
和 activation。上下文计划按文件保留 source identity 与 revision；最终文本带 scope、root、activation
和 revision。相同正文的不同文件不会按正文去重。

产品提示中的 `instruction-priority` 统一规定：

- 系统、产品安全规则与工具权限不受 Markdown、Skill、附件或委托任务覆盖。
- 在上述限制内，当前用户明确要求优先于持久指令；个人规则优先于目录规则。
- 目录规则只适用于声明的 root；子目录规则和 `ASH.md` 可以细化约定，不能默默取消上层明确约束。
- 同级冲突不按文件名字典序决定胜负；阻碍任务时说明冲突并澄清。
- 手动附加、工具读取、Skill 激活、消息位置不提升来源权威或扩大作用范围。
- 当前自动规则快照决定当前激活规则，旧对话副本不重新激活已删除或撤权的规则。

显式附件保存本次选择时的正文与来源标记，仍作为普通 Turn 上下文保存；它不变成系统指令。
Core 不解析自然语言冲突，也不声称通过排序保证模型遵守。权限与文件工具前置条件由执行路径检查。
“已选择”“已注入”“已读取”和“已遵守”是不同结论，读取成功不能作为遵守证明。

每次调用重新选择当前授权范围的文件并计算正文 revision，不冻结旧 catalog 来换取缓存命中。
逐文件来源存在于内部上下文计划与渲染内容中；尚无独立的逐调用指令清单查询 API。

### 6.3 结构不变量

任何 ContextPlan 必须满足：

- 当前用户输入不可被预算算法删除；
- Tool Result 必须引用可见 Tool Call；
- 需要继续执行的 Tool Call/Result group 原子保留；
- Agent result 必须引用可见 delegation/message identity；
- checkpoint 与 tail 不重复覆盖同一 source range；
- omission 不破坏角色和调用边界；
- provider 不支持的内容只能按显式降级策略转换或报错；
- reasoning/plan 是否回灌必须由 canonical contract 明确允许。

### 6.4 模型输入逐项限幅

新增或调整模型可见片段时，必须明确 owner、来源与 revision、大小预算和超限处理，并通过现有
`ContextPlanner` 与 `ContextAssembler` 入口注入。限幅不能只覆盖工具结果而让指令、附件或扩展贡献
无限增长；预算遵循本系统契约，不照搬其他仓库的固定 token 阈值。

`ContextPlanner` 先校验 durable `ThreadItem` 形状，再从同一批 Item 生成只属于本次规划的
bounded clone。Thread event、`ThreadSnapshot` 和 attachment object 都不被改写：shell 结果按
30 KiB 保留头尾，`read_file` 按 2000 行和每行 2000 字符限制，`grep`/`glob` 保留 100 条，带
MCP provenance 的结果按 25 KiB 保留头尾。截断诊断记录原始大小、遗漏量和继续读取或缩小查询的
动作。

普通 `ContextPlan`、预算估算、自动压缩和供应商 overflow recovery 共用这份 bounded clone，避免
超大 durable 结果在截断前独占窗口；structured Tool Result 按实际 `ContentPart` 计量，不重复把
fallback text 算作第二份模型内容。图片 admission 只做安全校验和必要的格式 canonicalization，不按
provider 窗口降采样；模型调用和 preflight
在 attachment materialization 边界读取选中 provider/model 的 detail policy，生成临时降采样 data
URL，canonical attachment reference 继续作为 durable authority。

## 7. 上下文预算

### 7.1 预算输入

内置模型的容量由 `models/<provider>.json` 的 `context_window` 声明；`context_window_options` 只在需要独立预算档位时填写，第一项作为默认执行预算。没有档位声明时，目录解析生成等于容量的唯一档位；容量未知时预算仍未知。`models-manager` 按准确模型身份读取声明，合并用户配置和当前连接的目录容量；App Server 再把有效预算冻结给本轮 Core。Core 不按型号名称选择默认窗口或扩展档位。模型声明与校验规则见 [模型声明文档](../crates/model-provider-info/docs/model-provider-info.md#7-静态模型元数据)。

预算至少包含：

- model context window；
- reserved output tokens；
- system/developer instruction cost；
- Tool definitions cost；
- current Turn minimum；
- Tool/Agent continuation minimum；
- safety margin；
- compaction threshold；
- estimator revision。

预算计量与响应 usage 是两类事实：前者在调用前判断候选请求能否发送，后者在调用完成后记录实际
消耗。provider 契约决定预检准确度。估算的 measured value 用于诊断，预算边界使用带策略余量的
accounted value。

不得使用一个含义不明的 `max_tokens: Option<u32>` 同时表达 context window、output limit 和缺省。
这些值使用独立 newtype/enum。

### 图片和音频附件

[附件服务](../crates/attachments/src/lib.rs) 接收本地字节、分块上传和工具返回的媒体。
远程导入限图片，每次解析地址和重定向都要检查实际目标，拒绝私网、URL 凭据与 HTTPS 降级。
图片核对声明格式后规范化。[音频校验](../crates/utils/audio/src/lib.rs) 接受 WAV、MP3、M4A、WebM 和 Ogg，
要求单音轨、非空、可测量且不超过一小时。按包时间戳估算每秒 10 个 token，向上取整，仅用于上下文规划。
`tests/fixtures/tone.*` 是由一秒 440 Hz 单声道、16 kHz PCM 测试音转码的容器样本。

[附件存储](../crates/attachment-store/src/lib.rs) 在事件提交前发布不可变对象，每个最多 16 MiB。
文件路径为 `attachments/sha256/<前两位>/<摘要>`。同目录临时文件同步后以不覆盖方式发布，重复内容复用，
Unix 还同步目录。读取拒绝符号链接并重新检查摘要、长度、类型和尺寸或时长。
会话只保存引用，尚无孤立对象回收。清理前须确认所有持久会话都已解除引用。

模型请求只把副本中的引用转成 data URL，按模型限制缩放图片，音频保留原编码。
内联数据直接校验，计量和调用不新增存储对象。上传协议见[图片与音频附件](../crates/app-server-protocol/README.md#图片与音频附件)。

### 7.2 预算顺序

推荐顺序：

```text
model context window
− reserved output budget
− mandatory instructions/tools/current input
− safety margin
= history budget
```

历史选择按完整语义单元处理，而不是按字符串尾部截断：

- Turn group；
- Tool Call/Result group；
- Agent delegation/result group；
- checkpoint + uncovered tail；
- attachment/artifact reference group。

自动压缩阈值只决定何时产生压力，不是模型硬窗口。普通规划使用 pressure limit；独立压缩请求
可以使用完整 context window，但仍扣除 reserved output 与 safety margin，并且它自身必须通过
预算估算。这样低阈值会更早压缩，却不会错误拒绝仍可装入模型硬窗口的 source prefix。

Core-managed plan 会把同一份 `reserved_output` 写入该次不可变 `ModelRequest`。Provider 配置只在
请求没有显式 limit 时提供缺省，因此 budget 与实际输出上限不会在 invoke 前因配置刷新而漂移。

### 7.3 Overflow 结果

预算不足必须产生明确 outcome：

- `NeedsCompaction`；
- `CurrentInputTooLarge`；
- `MandatoryInstructionsTooLarge`；
- `ToolDefinitionsTooLarge`；
- `CheckpointCapacityTooSmall`；
- `CompactionSourceTooLarge`；
- `UnsupportedContextShape`。

不能静默删除当前输入、权限约束或未完成 Tool/Agent continuation。

已知窗口可以来自内置 `ModelInfo`，也可以由 `ModelProviderConfig.model_context` 按模型 ID 配置；
App Server 统一读取静态规格和当前连接的缓存目录，冻结每轮预算；窗口未知时返回具体的
`ModelConfiguration`，不调用模型。通用引擎的 `ProviderManaged` 仍供显式委托预算的嵌入方使用，
产品配置路径不产生该状态。

Core 将最近一次被接受、具有完整输入和输出 usage 的响应边界写入 `ModelResponseEvaluated`，
与该响应生成的消息一起提交。重启后，Thread 回放恢复估算版本、前缀摘要、覆盖项数、已报告总量和临时内容估算值。
前缀摘要不含原文。失败、被替代或缺少完整 usage 的响应不会覆盖上次有效边界。
模型、思考档位、工具、必需指令、checkpoint 与模型可见历史前缀一致时，Core 以
`input_tokens + output_tokens` 为基数，按字节和内容类型估算后续新增项。环境、提示、可选指令和
检索材料按本次实际选择调整。缓存与思考明细已包含在总量内。缺少 usage 的响应留在未计量部分。
旧历史没有边界、估算版本变化或前缀不匹配时，Core 对完整输入做确定性估算。

支持[远程预检](model-provider.md#52-输入-token-计量矩阵)的连接在距压力线不足 10%（至少 4096 tokens）、
压缩后或计量触发重新规划时复核最终请求。预检不可用时沿用当前估算，取消会中止请求。

冻结模型的调用将输入估算和版本写入 `ModelInvocationRecorded`，与 provider 实际 usage 分开保存。
reducer 按 Thread、模型和估算版本重建校准值。完整输入估算可根据历史低估比例收紧预算，
增量估算不对已计量部分重复校准。估算不会补入用量、成本或目标消耗。

## 8. 压缩

### 8.1 持久化压缩摘要

本节的 `ContextCheckpoint` 是模型输入摘要。用户选择消息节点回到过去使用 `MessageCheckpoint`，其历史和文件边界见 [`protocol.md`](protocol.md#6-消息恢复点与共享历史)。共享历史前缀可在一个绑定事件内覆盖多个 Turn；压缩必须按 `referenced_items` 选择连续前缀，边界只能落在已结束 Turn 或本轮已完成的工具调用组之后，摘要 digest 同时覆盖事件来源和实际 Items。后续摘要不能覆盖倒退或不连续的内容。

恢复分支只读取选定消息边界之前的原记录；在该位置之后产生的摘要不会继承。压缩保留原始消息和文件恢复证据。

Checkpoint 至少记录：

- stable checkpoint ID；
- source Thread；
- covered sequence range；
- referenced Item/Event IDs；
- source digest；
- summary 内容或 artifact reference；
- schema、prompt 与 context policy revision；
- generator/model metadata；
- creation time；
- verification status。

原始 event log 永不因 compaction 删除。

执行设置由接受请求时写入的 `Turn` 保存：指令、模型、Advisor、工具范围、工具模式和审批模式都随 Turn 冻结。重启后准备模型请求仍读取这个 Turn；压缩摘要只记录被覆盖的上下文，不重复保存执行设置。派生子 Agent 时，协调器从父 Turn 生成不可变种子。旧记录若缺少当时冻结的指令，会明确拒绝恢复执行，不能用当前用户配置猜测历史设置。

### 8.2 压缩流程

```text
ContextManager detects pressure
→ returns NeedsCompaction(CompactionPlan)
→ Turn/Core orchestration invokes CompactionService
→ validate summary + provenance + digest
→ ThreadController durable commits checkpoint
→ install new ThreadSnapshot
→ ContextManager invalidates old window/cache
→ prepare again from committed snapshot
```

Summary model I/O 不持有 Thread writer。只有 checkpoint durable commit 后，后续 invocation 才能
依赖它。

### 两种自动压缩方式

`[agent.context]` 提供以下策略。它由 Config 保存，App Server 接受 Turn 时冻结到 command receipt；
Core 从持久记录规划执行，子 Agent、Goal 续跑和进程恢复继承同一策略。修改配置不改变正在执行的 Turn。

具体模式和交接术语属于开发诊断。TUI 的 `/usage`「上下文」页 只报告用量、剩余容量、压缩预留和触发阈值；
模式及内部预算通过开发构建的 `/debug-context` 查看，正式构建不注册或执行该命令。

| 方式              | 达到压力线后的行为                                                                     | 适合的情况                               |
| ----------------- | -------------------------------------------------------------------------------------- | ---------------------------------------- |
| `summary`（默认） | 先移除近期保留范围之外的大段成功只读工具结果；仍超预算时摘要最老连续前缀，保留近期交互 | 日常对话、需要近期原文的编辑与调试       |
| `handoff`         | 当前模型携带工作上下文生成交接记录，持久化后切换为记录、用户指令和未覆盖尾部           | 长时间自主任务、多个上下文窗口内持续执行 |

只读清理只处理 `read_file`、读操作的 `file-system`、`grep` 和 `glob` 的旧纯文本成功结果。
调用参数、错误、结构化结果和近期内容仍保留；被移除正文在模型输入中带 durable item 引用与重读提示。
清理不改变持久历史，摘要源使用逐项有界的原始结果，而不是清理标记。

两种方式都可在同一 Turn 中多次产生 checkpoint。当前 Turn 的全部用户输入始终保留；并行 Tool
Calls 及其 Results 不能拆开，未解决调用不能被覆盖。已被 checkpoint 覆盖的用户输入继续出现在
模型请求中，但 source 引用不会重复追加。新 checkpoint 的来源和摘要必须通过验证，提交之后
才重建模型输入。取消、生成失败或序列冲突不清空窗口，也不自动重复已完成的工具动作。

摘要目标由 `summaryTokens`、输出预留和剩余容量共同约束，不再固定最多 2048 tokens。
`recentTokens` 是近期原文保留目标；小窗口按实际剩余容量收紧，不能挤掉用户指令或摘要 framing。
源材料超过硬窗口时分批处理，每批必须缩短已保留的内容。

交接策略把普通压力线限制为原压力线与“硬输入上限减 `bufferTokens`”中的较小值。
已有自动压缩预留足够时不重复扣除；`stateTokens` 限定交接记录输出。专用交接请求关闭任务工具，
保留工作指令、已有 checkpoint 和当前工作历史，只要求保存目标、纠正、已完成行动、证据、待办与下一步。
缓冲不会允许普通任务继续越过压力线。该请求独立检查硬容量，并在支持时计数实际请求；没有容量
就明确失败，不发送越过已知硬上限的请求。交接记录采用独立 prompt/policy revision，继续通过同一
checkpoint digest 和持久化链路恢复。

这两种策略借鉴分层摘要与交接缓冲的思路。Ash 的 `handoff` 是“当前模型专用交接调用后切换”，
不是 Codex 特定模型的 notes 工具自主收尾，也不宣称复刻 Claude Code 的内部实现。由上游持有
远端历史的订阅后端仍由上游控制压缩；这些本地策略用于 Ash Core 执行的模型请求。
配置示例和范围见[上下文压缩配置](config.md#上下文压缩)。

### 8.3 供应商溢出恢复

当普通请求已经发送、供应商仍返回 `ContextOverflow` 时，Core 不猜测一个新的模型窗口，也不清空对话。`ContextPlanner::prepare_overflow_recovery` 只选择当前 Turn 之前的 terminal 历史前缀；如已有 checkpoint，可连同未覆盖 tail 一起重新压缩。目标摘要最多 1024 个估算 token，并且必须小于被吸收历史的估算大小。

```text
provider ContextOverflow
→ derive overflow CompactionPlan from latest durable ThreadSnapshot
→ generate bounded summary without tools or current-Turn input
→ atomically commit ContextOverflowRecoveryCommitted(checkpoint + turn_id)
→ rebuild ModelInvocationSnapshot from the committed ThreadSnapshot
→ retry the ordinary model request once
→ second ContextOverflow becomes stable contextOverflow
```

`ContextOverflowRecoveryCommitted` 同时是 checkpoint 事实和 Turn 级单次恢复标记。reducer 只允许它绑定一个 Running Turn，验证 covered range 早于当前 Turn 的第一条 durable Item，并拒绝同一 Turn 的第二个恢复 checkpoint。取消发生在摘要生成或提交前时不会产生 checkpoint；取消与提交竞态时最多留下已验证 checkpoint，后续模型重试仍会先看到 cancellation。进程在提交后、重试前退出时，普通 model-only Running Turn 按既有恢复规则转为 Interrupted，不自动重放可能已经发生的模型调用。

若当前 Turn 之前没有可压缩历史，或压缩请求本身溢出，当前 Turn 直接以稳定 `contextOverflow` 失败，不进入递归压缩。

### 8.4 手动压缩

`/compact [保留提示]` 不是普通消息，也不复用正在运行的 Turn。App Server 通过 typed
`SessionRequest::CompactContext` 创建独立的 `ThreadCommand::CompactContext` Turn，并把所选模型和
经过大小校验的可选提示冻结在 command receipt 中。相同 command ID 与相同 payload 在恢复后返回
原 Turn；不同 payload 冲突；Thread 上存在任何非终态 Turn 时拒绝开始，因此手动压缩不可 steering，
也不会与模型或工具副作用竞态。

本地执行器从最新 checkpoint 之后选择最老的完整 terminal durable 前缀。未完成 Turn、未配对的
Tool Call/Result 组和压缩 Turn 自身都不进入 source；选择与普通压缩共用 bounded clone。Core-managed
窗口会把过长 source 分批变成连续 verified checkpoint，每次模型 usage 都先写入 durable ledger，
再提交 checkpoint 并从最新 snapshot 重规划。没有安全候选时 Turn 直接完成；生成、验证或 commit
失败时当前批次不产生 checkpoint，Turn 以 canonical failure 出现在对话。

可选保留提示作为 compaction model request 中独立于 untrusted durable source 的用户要求，不写成
Thread 用户 Item，也不改变 Core compaction prompt revision 或 checkpoint source provenance。
订阅后端对无提示请求调用 upstream `thread/compact/start`，压缩状态由远端 Thread 拥有；上游没有
保留提示字段，因此带提示的订阅请求明确失败，不能静默忽略。

### 8.5 恢复与失效

以下情况会使 checkpoint commit 或 event replay 失败即关闭，损坏的摘要不会进入 projection：

- source range 不存在或重叠错误；
- digest 不匹配；
- schema/policy 不兼容；
- referenced Item 缺失；
- checkpoint 来自另一个 Thread；
- schema/policy revision 缺失；
- checkpoint range 倒退或不是 Thread 前缀。

当前不会在已损坏 event stream 上静默跳过 checkpoint 后继续恢复；原始事件也从不因压缩删除，
因此后续可以增加显式修复/隔离工具，而不用依赖摘要作为唯一副本。

Provider/model 切换不自动使 checkpoint 失效，但必须重新按新 model limits 和 capabilities 规划。

## 9. 上下文窗口与供应商变更

Context window 是模型可见历史的派生窗口，不是新的 history aggregate。

每次 model/provider/context policy 变化：

```text
wait for safe point
→ freeze new revisions
→ invalidate incompatible cached plan/baseline
→ rebuild from durable ThreadSnapshot
→ create new ModelInvocationSnapshot
```

Core 为普通 Turn 请求写入 Session 级 prompt cache key，并在 `ContextPlan` 组装时标出当前 Turn 之前的可复用输入前缀。同一 Session 内的 fork 保留原消息与 key；委托说明追加在前缀之后。模型、工具集、权限指令或模型可见环境变化仍可能改变请求，不能由 AgentId 相同推断缓存命中。

普通续写保持未变化内容的顺序与可复用前缀稳定，不为更新动态信息而无故重写历史前缀。
rewind、压缩、指令更新或撤权仍按各自契约生效，缓存复用不能覆盖正确性。

OpenAI 公开 Responses API 对支持模型将 Core 前缀终点映射为显式缓存断点；旧模型保持自动缓存。model-provider 按登录通道选择 `ApiEndpoint::ChatGptResponses`，由 ash-api 省略订阅接口不支持的断点，并将同一缓存 key 写入 `session-id` 请求头。续写、fork、消息恢复和认证重试共用这个协议入口，调用者请求和认证 target 不被改写。结构化工具结果和图片能力与断点支持分别处理。供应商行为见 [Prompt caching](https://developers.openai.com/api/docs/guides/prompt-caching)，跨 provider 的请求头规则与验证见[模型 API 协议](model-api.md#14-供应商配置档案验证矩阵)。

Provider response ID、缓存命中和连接状态都不是恢复正确性的前提。

## 10. 多 Agent 规则

每个 child Agent 的 ContextManager 只读取：

- child Thread 的 durable history；
- spawn 时固定的 `AgentContextSeed`；
- durable delivered parent/peer messages；
- child 自己的 policy/environment snapshot。

它不能读取 parent/sibling 的 live history 或 ContextManager。

Spawn context mode 必须显式：

```text
Fresh
Selected(item/artifact references)
ForkedPrefix(full | last turns | checkpoint plus tail)
```

Full 模式以 `HistoryPrefixBound` 引用原始事件；Selected、LastTurns 与 CheckpointAndTail 只物化明确选中的有界内容。所有模式都固定 parent Thread sequence 和 provenance。Spawn 后 parent compaction 或继续执行不改变
child 的 seed。Child result 回到 parent 后只是一个有界、可追踪的 durable result Item，由 parent
ContextManager 决定是否选入下一次 ContextPlan。

详细协议见 [`core-multi-agent.md`](core-multi-agent.md)。

## 11. 目录与可见性

```text
crates/
├─ context-engine/
│  └─ src/
│     ├─ budget.rs
│     ├─ measurement.rs
│     ├─ planner.rs
│     └─ *_tests.rs
└─ core/src/
   ├─ context.rs
   ├─ context/
   │  ├─ model.rs
   │  ├─ plan.rs
   │  ├─ assembler.rs
   │  ├─ compaction.rs
   │  ├─ instructions.rs
   │  ├─ invocation.rs
   │  ├─ planner.rs
   │  ├─ skills.rs
   │  └─ *_tests.rs
   ├─ context_manager.rs
   └─ context_manager_tests.rs
```

`context-engine` 保存可跨产品和 provider 复用的预算 value 与纯判定；Core `context` 保存 Thread 内容
选择和组装算法；`context_manager` 保存 per-loaded-Thread 协调逻辑。Core 两个模块默认 private。
`ContextSource` 是 Core 的通用可选 evidence port：host 可在 Turn 第一次 model invocation 前返回带
provenance 的 bounded evidence。Core 对已知窗口最多分配 input budget 的 1/8，按转义和封装后的字节
估算，并把数据作为 `trust="untrusted-data"` 的用户消息插在当前输入之前。
Memory 由 `ext/memories` 通过 `ContextContributor` 注册。`ContextEvidence` 由 `context-fragments`
定义，请求身份由 `extension-api` 定义。Core 先按注册顺序收集扩展材料，再按来源名称收集 host port，
两者共用同一预算与低信任入口。
各条材料保留独立来源、引用和 revision。
来源失败会结束本次 Turn，取消继续传播，不能使用已经收集的
部分内容继续调用模型。压缩或 token 计量导致准备重试时重新读取，避免保留已删除或撤销授权的材料。
Memory 自动读取由 [Memory API](app-server-api.md#memory)
按作用域独立授权，默认关闭。
只有确有外部消费者时才从 `lib.rs` 导出窄 value/port，不能公开 cache、baseline、window mutable
state 或 ContextManager 自身。

长期 ownership：

```text
ThreadController
└─ LoadedThreadState
   └─ ContextManager

TurnExecutor
└─ asks ContextManager to prepare
   └─ receives immutable ContextPlan
```

## 12. 当前实现与扩展点

| 能力                                             | 状态      | 边界                                                                                                                                |
| ------------------------------------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 不可变输入、纯规划器和调用快照                   | ✅ 已实现 | 同一输入产生确定性选择；倒退 sequence 被拒绝                                                                                        |
| 通用 Skill 指令端口与预算行为                    | ✅ 已实现 | 外部返回 `Required / BestEffort`；Core 不拥有 Skill 发现或选择                                                                      |
| durable checkpoint、摘要生成、commit 后重规划    | ✅ 已实现 | 原始 event log 永不删除；压缩请求本身也受预算限制                                                                                   |
| 供应商上下文溢出恢复                             | ✅ 已实现 | 只压缩 terminal 旧历史；checkpoint 与 Turn 恢复标记原子提交；最多重试一次                                                           |
| 已知模型窗口的生产启用                           | ✅ 已实现 | 内置规格、缓存发现或 `model_context` 提供容量；未知窗口阻止调用并提示配置                                                           |
| 通用预算与精准/估算计量契约                      | ✅ 已实现 | `ash-context-engine` 统一压力线、硬窗口和保守记账判定                                                                               |
| provider input-token preflight                   | 部分具备  | 连接按声明执行远程预检，失败时沿用 Core 估算                                                                                        |
| 增量输入估算                                     | ✅ 已实现 | 基于最近一次完整 usage 与其后的新增内容，前缀失效时按完整输入估算                                                                   |
| provider usage 校准                              | ✅ 已实现 | estimate 与 usage 仍是独立 durable 字段；按 Thread、冻结模型和 estimator revision 重建只影响未来 Core-managed capacity 的非对称 EMA |
| provider prompt cache intent                     | ✅ 已实现 | Session 级 key + 请求内前缀断点；fork 继承检查点和历史前缀，cache miss 不影响正确性                                                 |
| cache/reference baseline                         | 推迟      | 只有性能证据证明重复组装是瓶颈后才增加                                                                                              |
| Agent seed、跨 Thread 选择与 reference resources | 尚未完成  | 不能读取其他 live `ContextManager`                                                                                                  |

后续扩展不得先复制 mutable history。cache、baseline 和校准投影必须是可丢弃派生状态；恢复校准
所需的调用前 estimate/revision 与 provider usage 已进入 durable Thread fact。其他会改变恢复语义的
内容也必须先进入 durable fact。

## 13. 验证

必须覆盖：

- 相同 ContextInput 产生字节级等价的 ContextPlan；
- 指令放置顺序、角色与来源；
- budget boundary 与 mandatory overflow；
- Tool Call/Result 原子保留；
- Agent delegation/result 原子保留（阶段 D protocol 类型落地后启用）；
- checkpoint + tail 无遗漏、无重复；
- corrupt checkpoint replay fail closed，且原始 event log 保持完整；
- provider/model/policy revision invalidation；
- ContextManager 丢失后从 durable facts 重建等价结果；
- parent/child/sibling context 隔离（多 Agent 运行时落地后启用）；
- compaction crash before/after durable commit；
- provider overflow 的 commit-before-retry、二次溢出、取消与 restart no-replay；
- current input 永不被静默删除。

手动运行真实缓存验证：

```bash
just test ash-app-server-runtime --lib luna_cache_survives_fork_and_message_restore_after_restart -- --ignored --nocapture
```

该测试仅使用 Luna／low 和合成文本，读取已有 Codex 登录状态，不刷新或改写凭据。它经过 SQLite 历史、Core 执行循环和真实模型通道，比较原分支、fork、重新打开数据库后的消息前后恢复，并输出各次调用的输入、缓存读取、缓存写入、输出 token 和耗时。默认测试不发送这些真实模型请求；缓存未命中时保留测量结果并明确失败，不能把本地前缀相等当作服务端命中。

2026-09-10 的 Luna／low 订阅通道实测定位了此前全为 0 的原因：Ash 只发送了 body 中的 `prompt_cache_key`，缺少 Codex 同时发送的 `session-id` 请求头。固定输入的对照显示，仅补 `session-id` 即可命中；单独补 `thread-id`、`x-client-request-id` 或 `client_metadata` 不能替代它。Responses Lite、verbosity 和 turn-state 不属于这次修复的必要条件。原始 SSE 与 Ash 解析后的缓存计数一致。

正式通道补齐请求头后，约 14.3k 输入的原分支续写、fork、重新打开数据库后的消息前后恢复，以及完全相同请求对照都报告 14,080 个缓存读取 token；首轮为 0。历史、身份和请求前缀断言通过，登录凭据未改写。该通道本次仍报告 `cache_write_tokens = 0`，不能据此推断没有写缓存。模型服务的路由和缓存状态仍可能使后续运行出现未命中。

针对路由头的独立对照与原始 SSE 用量核对：

```bash
just test ash-model-provider --lib live_luna_cache_requires_session_routing_header -- --ignored --nocapture
```

## 14. 固定决策

- Context 属于一次 model invocation；
- ContextManager 属于一个 loaded Thread；
- Session 和 Agent tree 不拥有共享 ContextManager；
- Thread event stream 是唯一 history authority；
- ContextManager 可丢失、可重建；
- ContextAssembler 保持纯组装；
- 模型无关预算公式和 token 计量结果属于 `ash-context-engine`；
- 选择、预算和 compaction 决策不进入 provider adapter；
- checkpoint durable，但不删除原始 history；
- 多 Agent 只通过 immutable seed 和 durable message/result 传递 context；
- 跨 Thread memory 在单独 RFC 完成前不进入 ContextManager。

Code Mode 重新绑定工具服务时同步更新工具与权限服务，并保留共享的单元、父调用关系和会话存储。已有单元保留创建时的调用服务与冻结目录；宿主只授权隔离运行器的控制操作，每个嵌套工具仍经过自己的权限检查。
