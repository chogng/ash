# Library

[资源库入口](browser/library.contribution.ts) 注册 [LibraryEditor](browser/libraryEditor.ts) 和[资源库命令及菜单](browser/libraryActions.ts)。资源库沿用原有命令和导航地址，保留侧栏排序和历史记录。

各功能通过 [registerLibraryPage](browser/library.ts) 注册标签、顺序和挂载方法。资源库首次打开时选中标记为 `isDefault` 的页面，未指定时选中第一个标签。编辑器在首次选中标签时提供搜索区、操作区、内容区和滚动容器。切换时保留页面实例，通知页面暂停或恢复可见区域的工作。键盘帮助和焦点由当前页面提供。

作品和素材在同一窗口内共用网格或列表布局。两页使用相同的[工具栏和条目控件](browser/libraryWidgets.ts)，各自提供筛选条件、预览和操作。切换布局时保留已挂载的条目。聊天始终使用列表。

- [Assets](../assets/browser/assetsPage.ts) 管理素材搜索、筛选、导入、编辑和素材集。
- [Artifacts](../artifact/browser/artifactsPage.ts) 管理作品目录、新建入口、文件夹、排序、预览和返回焦点。
- [Chats](../chat/browser/chatsPage.ts) 管理聊天搜索、新建聊天和列表加载。
