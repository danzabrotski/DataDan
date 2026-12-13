//! The engine boundary.
//!
//! Everything above this module (the core, the commands, the stores) is
//! engine-agnostic: it speaks in [`Driver`] and [`Session`] and in the wire
//! types of [`crate::model`]. Everything engine-specific — SQL text, catalog
//! queries, DDL, type mapping, TLS setup, error classification, statement
//! classification (read-only guard, cursor eligibility, transaction tracking)
//! — lives in a submodule per engine, today only [`postgres`].
//!
//! # Adding an engine
//!
//! 1. Add a literal to `Engine` (here in `model.rs` and in `src/domain/Connection.ts`).
//! 2. Create `driver/<engine>/` with a type implementing [`Driver`] (test and open
//!    connections from [`ConnectParams`]) and one implementing [`Session`] (catalog,
//!    query runs with cancellation, console connections, edits, export).
//! 3. Map the engine's failures to [`AppError`] kinds (`auth`, `unreachable`, `tls`, …)
//!    and its column types to [`TypeCategory`](crate::model::TypeCategory); return
//!    values in the engine's text format.
//! 4. Return the driver from [`driver_for`].
//!
//! Sessions report cancellation through [`RunControl`]: the core registers one per
//! `queryId`, enforces `timeoutMs`, and calls [`RunControl::cancel`] on
//! `query_cancel` or expiry; the driver installs a [`Canceller`] for the connection
//! it runs on and checks [`RunControl::is_cancelled`] between round trips.

pub mod postgres;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use async_trait::async_trait;
use tokio::io::AsyncWrite;

use crate::error::AppError;
use crate::model::{
    ConnectionProfileInput, CompletionCatalog, DiagramCatalog, DatabaseInfo, EditStatement, Engine, ExportFormat, ObjectDetails,
    ObjectInfo, ObjectKind, QueryResult, SchemaInfo, SslSettings, TestResult, TransactionAction,
    TransactionStatus,
};
use crate::secrets::Secret;
use crate::operations::{ReadOnlyQuery, Rows, Catalog, Response};

/// Everything needed to open a connection. `Debug` never shows the password.
#[derive(Debug, Clone)]
pub struct ConnectParams {
    pub host: String,
    pub port: u16,
    pub database: String,
    pub user: String,
    pub password: Option<Secret>,
    pub ssl: SslSettings,
    /// `None` waits indefinitely (libpq's `connect_timeout=0`).
    pub connect_timeout: Option<Duration>,
    pub read_only: bool,
}

/// What a session reports about itself once connected.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SessionMeta {
    pub database: String,
    pub server_version: String,
    pub user: String,
    pub read_only: bool,
}

/// Where a run executes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunTarget {
    Pool,
    Console(String),
}

#[derive(Debug, Clone)]
pub struct RunRequest {
    pub query_id: String,
    pub sql: String,
    pub max_rows: u64,
    pub target: RunTarget,
}

/// Identifies the object of a `catalog_details` call.
#[derive(Debug, Clone)]
pub struct ObjectRef {
    pub schema: String,
    pub name: String,
    pub kind: ObjectKind,
    pub signature: Option<String>,
}

/// Sends an out-of-band cancel for whatever runs on one connection.
#[async_trait]
pub trait Canceller: Send + Sync {
    async fn cancel(&self) -> Result<(), AppError>;
}

/// Shared state of one `query_run`: the cancel flag, whether the core's timeout
/// fired, and the canceller of the connection currently in use.
#[derive(Default)]
pub struct RunControl {
    cancelled: AtomicBool,
    timed_out: AtomicBool,
    canceller: Mutex<Option<Arc<dyn Canceller>>>,
}

impl RunControl {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    pub fn is_cancelled(&self) -> bool {
        self.cancelled.load(Ordering::SeqCst)
    }

    pub fn timed_out(&self) -> bool {
        self.timed_out.load(Ordering::SeqCst)
    }

    pub fn mark_timed_out(&self) {
        self.timed_out.store(true, Ordering::SeqCst);
    }

    pub fn set_canceller(&self, canceller: Arc<dyn Canceller>) {
        *self.canceller.lock().unwrap() = Some(canceller);
    }

    pub fn clear_canceller(&self) {
        *self.canceller.lock().unwrap() = None;
    }

    /// Flags the run as cancelled and asks the server to stop it.
    pub async fn cancel(&self) {
        self.cancelled.store(true, Ordering::SeqCst);
        let canceller = self.canceller.lock().unwrap().clone();
        if let Some(canceller) = canceller
            && let Err(err) = canceller.cancel().await
        {
            tracing::warn!(kind = ?err.kind, "cancel request failed");
        }
    }
}

/// Opens connections for one engine.
#[async_trait]
pub trait Driver: Send + Sync {
    /// Reject unsupported SQL before credential lookup or network I/O.
    fn validate_read_only(&self, query: &ReadOnlyQuery) -> Result<(), AppError>;
    /// Connects, measures a round trip and closes again.
    async fn test(&self, params: &ConnectParams) -> Result<TestResult, AppError>;
    /// Opens a session (a pool plus lazily created console connections).
    async fn open(&self, params: ConnectParams) -> Result<Arc<dyn Session>, AppError>;
}

/// An open connection to one database.
#[async_trait]
pub trait Session: Send + Sync {
    fn meta(&self) -> &SessionMeta;

    async fn databases(&self) -> Result<Vec<DatabaseInfo>, AppError>;
    async fn schemas(&self) -> Result<Vec<SchemaInfo>, AppError>;
    async fn objects(&self, schema: &str) -> Result<Vec<ObjectInfo>, AppError>;
    async fn details(&self, object: &ObjectRef) -> Result<ObjectDetails, AppError>;
    async fn diagram(&self, schema: &str) -> Result<DiagramCatalog, AppError>;
    async fn completion(&self) -> Result<CompletionCatalog, AppError>;

    /// One bounded, database-enforced read-only transaction, independent of consoles.
    async fn query_read_only(&self, query: ReadOnlyQuery, control: Arc<RunControl>) -> Result<Rows, AppError>;
    async fn catalog_read_only(&self, catalog: Catalog, control: Arc<RunControl>, deadline: tokio::time::Instant) -> Result<Response, AppError>;

    /// Runs one statement (or a batch) and returns at most `max_rows` rows.
    /// Read-only sessions refuse writes before contacting the server.
    async fn run(&self, request: RunRequest, control: Arc<RunControl>) -> Result<QueryResult, AppError>;

    async fn console_transaction(
        &self,
        console_id: &str,
        action: TransactionAction,
    ) -> Result<TransactionStatus, AppError>;
    async fn console_close(&self, console_id: &str) -> Result<(), AppError>;

    /// Runs the statements in one transaction; returns the changed row counts.
    async fn apply_edits(&self, statements: &[EditStatement]) -> Result<Vec<u64>, AppError>;

    /// Streams the result of `sql` to `out`; returns the number of data rows.
    async fn export(
        &self,
        sql: &str,
        format: ExportFormat,
        out: &mut (dyn AsyncWrite + Unpin + Send),
    ) -> Result<u64, AppError>;

    /// Closes the pool and every console connection.
    async fn close(&self);
}

/// The driver for an engine.
pub fn driver_for(engine: Engine) -> Arc<dyn Driver> {
    match engine {
        Engine::Postgres => Arc::new(postgres::PostgresDriver::new()),
    }
}

pub fn connect_params(profile: &ConnectionProfileInput, database: String, password: Option<Secret>) -> ConnectParams {
    ConnectParams {
        host: profile.host.clone(),
        port: u16::try_from(profile.port).unwrap_or(5432),
        database,
        user: profile.user.clone(),
        password,
        ssl: profile.ssl.clone(),
        connect_timeout: u64::try_from(profile.connect_timeout_sec)
            .ok()
            .filter(|s| *s > 0)
            .map(Duration::from_secs),
        read_only: profile.read_only,
    }
}
