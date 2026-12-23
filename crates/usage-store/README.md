# `ash-usage-store`

`UsageStore` 定义 Profile 用量的写入和查询接口。`ModelUsageEvent` 描述一次模型调用，`UsageStoreError` 表示读写失败。本 crate 只依赖 `ash-protocol`。

- 主对话在追加事件时通过 `ModelUsageEvent::from_conversation_event` 提取用量，与事件一起提交。恢复历史时不重复计入。
- 后台任务通过 `record_usage` 单独记账。即使模型没有返回 token 数，也保留调用次数。
- `visit_model_usage` 按完成时间的左闭右开区间查询，可按调用时的访问范围筛选。删除会话后仍保留用量。

[`ash-state`](../state/README.md) 提供 SQLite 实现，`ash-core` 按日期、模型和用途汇总用量。
