## 快速理解

`ash-codebase-store` 只负责三件事：

- 通过 SQLx 实现 Codebase 定义的异步源码、符号和向量存储接口。
- 拥有这些 SQLite 表、迁移、查询和领域记录映射。
- 使用 `ash-state` 提供的 Profile 路径、数据库权限和目录占用锁。
