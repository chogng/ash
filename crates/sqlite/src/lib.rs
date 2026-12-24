//! Domain-neutral SQLite opening policy and atomic, component-scoped migrations.
//! Domains retain their schema, migration list, transactions and database path.

mod database;
mod migrations;
pub use database::Database;
mod runtime;

pub use migrations::Migration;
pub use migrations::Migrator;
pub use runtime::SqliteDurability;
#[cfg(test)]
mod tests;
