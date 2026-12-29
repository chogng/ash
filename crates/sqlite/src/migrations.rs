type Upgrade = for<'a> fn(
    &'a mut sqlx::SqliteConnection,
    Option<u32>,
) -> std::pin::Pin<
    Box<dyn std::future::Future<Output = Result<(), String>> + Send + 'a>,
>;
enum Operation {
    Upgrade(Upgrade),
    Sql(&'static str),
}

/// One immutable step in a component's SQLite migration history.
pub struct Migration {
    version: u32,
    operation: Operation,
}

impl Migration {
    /// Runs a component-specific schema upgrade inside the migration transaction.
    pub const fn baseline(version: u32, upgrade: Upgrade) -> Self {
        Self {
            version,
            operation: Operation::Upgrade(upgrade),
        }
    }
    /// Registers SQL that runs inside the migrator's write transaction.
    pub const fn sql(version: u32, sql: &'static str) -> Self {
        Self {
            version,
            operation: Operation::Sql(sql),
        }
    }
}

/// A component owns its migration list even when it shares a database with other components.
pub struct Migrator<'a> {
    component: &'static str,
    migrations: &'a [Migration],
    latest: u32,
}

impl<'a> Migrator<'a> {
    /// Registers a nonempty list of consecutive versions under a stable component key.
    pub const fn new(component: &'static str, migrations: &'a [Migration]) -> Self {
        assert!(!migrations.is_empty() && migrations[0].version > 0);
        let mut index = 1;
        while index < migrations.len() {
            assert!(migrations[index].version == migrations[index - 1].version + 1);
            assert!(matches!(migrations[index].operation, Operation::Sql(_)));
            index += 1;
        }
        Self {
            component,
            migrations,
            latest: migrations[index - 1].version,
        }
    }
    fn check_version(&self, version: Option<u32>) -> Result<Option<u32>, String> {
        if let Some(version) = version {
            let baseline = &self.migrations[0];
            let supports_earlier = match baseline.operation {
                Operation::Sql(_) => false,
                Operation::Upgrade(_) => true,
            };
            if version > self.latest
                || version == 0
                || (version < baseline.version && !supports_earlier)
            {
                return Err(format!(
                    "unsupported {} SQLite schema version {version}",
                    self.component
                ));
            }
        }
        Ok(version)
    }

    fn sql_error(&self, error: impl std::fmt::Display) -> String {
        format!("SQLite {}: {error}", self.component)
    }
}

impl Migrator<'_> {
    /// Runs the component's SQL steps on one connection. A concurrent opener
    /// may finish a migration between the initial read and BEGIN IMMEDIATE.
    pub async fn run_async(&self, db: &mut sqlx::SqliteConnection) -> Result<(), String> {
        use sqlx::Connection;
        if self.version_if_initialized_async(db).await? == Some(self.latest) {
            return Ok(());
        }
        let mut tx = db
            .begin_with("BEGIN IMMEDIATE")
            .await
            .map_err(|e| self.sql_error(e))?;
        self.run_in_transaction_async(&mut tx).await?;
        tx.commit().await.map_err(|e| self.sql_error(e))
    }

    async fn version_if_initialized_async(
        &self,
        db: &mut sqlx::SqliteConnection,
    ) -> Result<Option<u32>, String> {
        match sqlx::query_scalar::<_, u32>(
            "SELECT version FROM ash_schema_migrations WHERE component=?1",
        )
        .bind(self.component)
        .fetch_optional(db)
        .await
        {
            Ok(version) => self.check_version(version),
            Err(sqlx::Error::Database(error))
                if error.code().as_deref() == Some("1")
                    && error.message().contains("no such table") =>
            {
                Ok(None)
            }
            Err(error) => Err(self.sql_error(error)),
        }
    }

    pub async fn run_in_transaction_async(
        &self,
        tx: &mut sqlx::Transaction<'_, sqlx::Sqlite>,
    ) -> Result<(), String> {
        sqlx::query(
            "CREATE TABLE IF NOT EXISTS ash_schema_migrations (
            component TEXT PRIMARY KEY, version INTEGER NOT NULL)",
        )
        .execute(&mut **tx)
        .await
        .map_err(|e| self.sql_error(e))?;
        let version = self.version_async(tx).await?;
        if version == Some(self.latest) {
            return Ok(());
        }
        for migration in self
            .migrations
            .iter()
            .filter(|step| version.is_none_or(|v| step.version > v))
        {
            let sql = match migration.operation {
                Operation::Sql(sql) => sql,
                Operation::Upgrade(upgrade) => {
                    upgrade(tx, version).await?;
                    continue;
                }
            };
            sqlx::raw_sql(sql).execute(&mut **tx).await.map_err(|e| {
                format!(
                    "{} SQLite migration {} failed: {e}",
                    self.component, migration.version
                )
            })?;
        }
        sqlx::query(
            "INSERT INTO ash_schema_migrations(component,version) VALUES(?1,?2)
            ON CONFLICT(component) DO UPDATE SET version=excluded.version",
        )
        .bind(self.component)
        .bind(self.latest)
        .execute(&mut **tx)
        .await
        .map_err(|e| self.sql_error(e))?;
        Ok(())
    }
    pub async fn version_async(
        &self,
        db: &mut sqlx::SqliteConnection,
    ) -> Result<Option<u32>, String> {
        let version = sqlx::query_scalar::<_, u32>(
            "SELECT version FROM ash_schema_migrations WHERE component=?1",
        )
        .bind(self.component)
        .fetch_optional(db)
        .await
        .map_err(|e| self.sql_error(e))?;
        self.check_version(version)
    }
}
