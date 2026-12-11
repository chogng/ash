# `ash-projects`

1. `ProjectCoordinator` 通过版本化命令维护 Project 的长期元数据、多根目录表、文件／文件夹资料引用以及 Session 弱关联。
2. Project 根只保存已规范化的 Environment、Dir 和显示信息，不创建 Grant，也不改变活动 Session 或 Thread。
3. `ProjectStore` 负责完整记录与命令回执的原子持久化；目录解析、授权和工作协调由 App Server 负责。
4. 归档后的 Project 可恢复；删除留下不可恢复的版本化墓碑，并清除目录、资料和 Session 引用。目录与读取 API 不返回已删除项目，重复删除命令仍返回原回执。删除不移除源文件或关联 Session。

资料引用只保存名称、文件／文件夹类型和规范化绝对路径，支持任意文件格式，不复制源文件、不授予访问权限。旧记录缺失 materials 时按空列表读取；更新详情省略 materials 时保留原引用，显式空列表清空引用。

Code Project 的 `primaryFolder` 指向现有的源文件夹。旧项目优先使用首个文件夹资料，其次使用首个目录根。更改主要文件夹与修改资料列表使用同一次版本校验。会话创建时读取项目默认目录，已有会话继续使用其执行目录。

Project 创建时记录 Unix 毫秒时间 `createdAtMs` 与 `updatedAtMs`。后续成功命令保留创建时间并推进更新时间，系统时钟回拨不会使更新时间倒退；重复命令返回原回执中的时间。存储记录和 App Server 响应都必须包含这两个时间。
