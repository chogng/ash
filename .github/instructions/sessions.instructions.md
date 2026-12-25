---
description: Routes Agents Window and shared Workbench Sessions work to its on-demand development skill.
applyTo: "**/src/ash/sessions/**,**/src/ash/workbench/{services/sessions,browser/parts/sessions,contrib/sessions,contrib/sessionChanges}/**"
---

# Agents Window

For implementation, review or design in this area, use the [sessions skill](../../.agents/skills/sessions/SKILL.md).

For Agent Window design decisions, use [Agent Window design](../../.agents/skills/agent-window-design/SKILL.md). Shared token registration and CSS variable naming follow [design-tokens.instructions.md](design-tokens.instructions.md).

## Sidebar context menus

- Register each project or conversation context-menu entry under the corresponding Chat or Code menu ID in `Menus`.
- Register shared entries explicitly under both menu IDs and reuse the same command implementation. Command registration alone adds no menu entry.
- Register mode-specific entries only under that mode's menu ID. Apply row and provider capability conditions within that menu.

## Learnings

* 在 Ash Sessions 中实际运行演示或测试会话时，只使用 6 Luna。如果 6 Luna 不可用，报告阻塞，禁止自动切换到其他模型。
* Activity Bar（含固定项和“更多”菜单）的焦点由窗口统一管理。入口命令须将本次激活的焦点意图传到打开请求，普通页面用 `entryOpenOptions(source)`，自定义视图传递 `preserveFocus`。异步加载期间不得根据全局输入状态重新推断。指针切页保留导航焦点，键盘激活聚焦目标并显示焦点提示。页面初始化和刷新不得抢焦点。新建聊天或会话等明确要求立即输入的操作仍聚焦输入框。选中态与键盘焦点独立呈现。
