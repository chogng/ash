# Ash Agent Instructions

When the user challenges your work, evaluate the feedback on its merits. If your reasoning still holds, defend it. If you’re unsure, investigate further. If you were wrong, acknowledge the specific mistake and correct it.

## Common rules

- 文案用直白、简洁的第三人称。`✅` 和 `❌` 仅用于二元判断。
- Agent Window 的界面设计、实现和评审先读 [Agent Window 设计](.agents/skills/agent-window-design/SKILL.md)。

- 测试和临时调试数据放在系统临时目录中。创建目录的脚本或 Agent 负责在成功、失败和中断后清理；需要保留的报告写到指定产物目录。
- write docs and source code in English.
- when you find the bug or other problems, try to find the root cause then fix it from here, rather than simply applying a patch or a symptom fix.
- you should prioritize composing existing, mature high-level abstractions rather than re-implementing low-level interactions within each individual business module.
- keep read the instructions when you modify the code like [best-practice instruction](.github\instructions\best-practices.instructions.md)
## core

- **Experience First.** Product, UX, or feature-scope tradeoffs. Choose user delight over implementation convenience.

## Verification

- **Make Operations Idempotent.** Designing commands, lifecycle steps, or loops that run amid crashes and retries. Converge to the same end state.
- **Migrate Callers Then Delete Legacy APIs.** Introducing a new internal API while old callers exist. Migrate and delete in one wave.

## References

../vscode, ../zed

## Maintaining instructions

- 每条规则和例外只维护一处，删除重复触发条件、文档索引和无约束的说明。
