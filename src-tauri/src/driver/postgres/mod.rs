//! The PostgreSQL driver: tokio-postgres + deadpool-postgres + native-tls.
//!
//! - [`connect`]: `Config` and TLS connector from a profile (the five libpq SSL modes).
//! - [`session`]: [`PgSession`](session::PgSession), the pool and console connections,
//!   query runs (prepare for types, simple protocol for text values, cursors), edits, export.
//! - [`catalog`] / [`ddl`]: catalog queries and readable DDL.
//! - [`sql`]: statement classification (read-only guard, cursor eligibility, transactions, tags).
//! - [`types`]: type → category mapping. [`errors`]: error → `AppError` classification.

pub mod catalog;
pub mod connect;
pub mod ddl;
pub mod errors;
pub mod session;
pub mod sql;
pub mod types;

use std::sync::Arc;
use std::time::Instant;

use async_trait::async_trait;
use tokio_postgres::SimpleQueryMessage;

use self::errors::{Phase, classify_error};
use crate::driver::{ConnectParams, Driver, Session};
use crate::error::AppError;
use crate::model::{SslMode, TestResult};

#[derive(Debug, Default)]
pub struct PostgresDriver;

impl PostgresDriver {
    pub fn new() -> Self {
        PostgresDriver
    }
}

fn first_value(messages: &[SimpleQueryMessage]) -> Option<String> {
    messages.iter().find_map(|m| match m {
        SimpleQueryMessage::Row(row) => row.get(0).map(str::to_owned),
        _ => None,
    })
}

#[async_trait]
impl Driver for PostgresDriver {
    async fn test(&self, params: &ConnectParams) -> Result<TestResult, AppError> {
        let target = connect::target(params)?;
        let client = connect::connect(&target, None).await?;
        let query_error = |e: tokio_postgres::Error| classify_error(&e, Phase::Query, &target.endpoint);
        let started = Instant::now();
        client.simple_query("SELECT 1").await.map_err(query_error)?;
        let latency_ms = (started.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
        let version = client.simple_query("SHOW server_version").await.map_err(query_error)?;
        let encrypted = target.ssl_mode != SslMode::Disable;
        let tls = match client.simple_query("SELECT ssl FROM pg_stat_ssl WHERE pid = pg_backend_pid()").await {
            Ok(messages) => first_value(&messages).map(|v| v == "t").unwrap_or(encrypted),
            Err(_) => encrypted,
        };
        Ok(TestResult { server_version: first_value(&version).unwrap_or_default(), latency_ms, tls })
    }

    async fn open(&self, params: ConnectParams) -> Result<Arc<dyn Session>, AppError> {
        Ok(Arc::new(session::PgSession::open(params).await?))
    }
}
