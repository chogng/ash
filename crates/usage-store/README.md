# `ash-usage-store`

`UsageStore` 定义 Profile 用量的写入和查询接口。`ModelUsageEvent` 描述一次模型调用，`UsageStoreError` 表示读写失败。本 crate 只依赖 `ash-protocol`。

- 主对话在追加事件时通过 `ModelUsageEvent::from_conversation_event` 提取用量，与事件一起提交。恢复历史时不重复计入。
- 后台任务在调用前通过 `session_label` 取得独立编号，响应后通过 `record_usage` 单独记账。即使模型没有返回 token 数，也保留调用次数。
- `visit_model_usage` 按完成时间的左闭右开区间查询，可按调用时的访问范围筛选。每次调用按调用 ID 去重，保留当时的参考费用和计价完整度。
- 归档和取消归档只更新标签状态。删除会话时解除会话 ID 关联，保留标签编号、创建和删除时间。缺少标签的调用单独汇总。
- `clear_usage` 单独清除全部 Profile 调用和已删除会话的标签，保留会话历史及其上下文计量。

[`ash-state`](../state/README.md) 提供 SQLite 实现，`ash-core` 按日期、模型、用途或会话汇总用量。
