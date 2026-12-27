# Library

[资源库入口](browser/library.contribution.ts) 注册活动栏操作和独立的 [LibraryView](browser/libraryView.ts)。资源库沿用原有命令和导航地址，保留侧栏排序和历史记录。

各功能通过 [registerLibraryPage](../../browser/ui/libraryPage.ts) 注册标签、顺序和挂载方法。资源库首次选中标签时提供搜索区、操作区、内容区和滚动容器。切换时保留页面实例，通知页面暂停或恢复可见区域的工作。键盘帮助和焦点由当前页面提供。

资源库在当前窗口内为作品和素材共用一个视图选择。两页通过[目录工具栏](../../browser/ui/libraryCatalogToolbar.ts)切换网格和列表，[卡片](../../browser/ui/libraryCardWidget.ts)保留原有的预览、标题和菜单。页面各自提供内容和操作。聊天始终使用列表。

- [Artifacts](../artifact/browser/artifactsPage.ts) 管理作品目录、新建入口、文件夹、排序、预览和返回焦点。
- [Chats](../chat/browser/chatsPage.ts) 管理聊天搜索、新建聊天和列表加载。
- [Assets](../assets/browser/assetsPage.ts) 管理素材搜索、筛选、导入、编辑和素材集。
