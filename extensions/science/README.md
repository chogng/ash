# Science

Science 是 Ash 随包提供的 Agent Window 扩展。Chat 侧栏的 Science 页面可创建数据分析、三维绘图、报告核验和论文检索草稿。用户可在“自定义”中停用扩展。

- [清单](package.json) 声明页面入口、Skill、MCP 服务和关联插件。
- [页面](browser/sciencePage.ts)、[样式](browser/sciencePage.css)和[内容](browser/content.json)共同定义整个工作台，包括中英文文案、插图和交互。
- [Skill](skills/science/SKILL.md) 描述工具选择和核验步骤。[本地分析](server/science.py)只处理本机数据。[文献检索](server/literature.py)向 Crossref 发送公开关键词或 DOI。

两个服务都只依赖 Python 3.9 及以上版本的标准库。宿主优先使用 Ash 管理的 Python，Unix 系统还可使用系统目录中的 python3。页面本身无法读取用户选择的文件，也不会发送聊天消息。

在 Ash 仓库根目录运行以下检查。第一项使用离线样本，第二项启动桌面客户端并检查工作台、草稿、启停、语言和主题。

```sh
python3 -B extensions/science/test/test_science.py
pnpm run smoketest test/smoke/areas/sessions/sessions-science.spec.ts
```

[工作台加载协议](../../docs/plugins.md#111-agent-window-的插件工作台)定义了页面与宿主之间的消息和权限边界。
