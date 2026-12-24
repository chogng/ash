# ash-sqlite

该库负责安全打开 SQLite 文件、配置连接和按组件执行原子迁移。SQLx 的 Database 为每个存储维护一个连接，异步锁保证事务独占该连接。

调用方选择数据库路径和 `SqliteDurability`。文件数据库使用 WAL、外键和 busy timeout；持久数据使用 FULL 同步，可重建数据使用 NORMAL 同步。Unix 数据库文件权限统一为 0600。

各模块维护自己的表结构、SQL、迁移清单和业务事务。Migrator 在同一个写事务中执行 SQL 脚本、异步 Rust 回填并更新 ash_schema_migrations。多个组件可共享同一个数据库，各自记录版本。
