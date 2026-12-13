//! A PostgreSQL session: a deadpool pool (catalog, `Pool` runs, edits,
//! export) plus one dedicated connection per console, created on its first run.
//!
//! Values travel in text format: a statement is prepared to learn its column
//! types, then executed with the simple query protocol. Console SELECTs run
//! through a cursor so an unbounded query never transfers more than
//! `maxRows + 1` rows.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use async_trait::async_trait;
use deadpool_postgres::{Manager, ManagerConfig, Object, Pool, RecyclingMethod, Runtime};
use futures_util::{StreamExt, pin_mut};
use postgres_native_tls::MakeTlsConnector;
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;
use tokio_postgres::error::SqlState;
use tokio_postgres::{CancelToken, Client, SimpleQueryMessage, SimpleQueryRow};

use super::connect::{self, ConnectTarget, NOTICE_BUFFER};
use super::errors::{Phase, classify_error, classify_pool_error, is_multiple_statements};
use super::sql::{self, ReadOnlyViolation, TxEffect};
use super::types::{category_of, display_name};
use super::catalog;
use crate::operations::{Catalog, Operation, Response, ReadOnlyQuery, Rows};

mod bounded;
use crate::driver::{Canceller, ConnectParams, ObjectRef, RunControl, RunRequest, RunTarget, Session, SessionMeta};
use crate::error::{AppError, ErrorKind};
use crate::export::{CsvRecordCounter, JsonArrayWriter, write_error};
use crate::model::{
    CompletionCatalog, DiagramCatalog, DatabaseInfo, EditStatement, ExportFormat, Notice, ObjectDetails, ObjectInfo,
    QueryResult, ResultColumn, Row, SchemaInfo, TransactionAction, TransactionStatus, non_negative_int,
};

const POOL_SIZE: usize = 4;
const POOL_WAIT: Duration = Duration::from_secs(30);
const CURSOR_SAVEPOINT: &str = "datadan_cursor_sp";
const EXPORT_BATCH: u64 = 1000;

struct PgCanceller {
    token: CancelToken,
    tls: MakeTlsConnector,
}

#[async_trait]
impl Canceller for PgCanceller {
    async fn cancel(&self) -> Result<(), AppError> {
        self.token
            .cancel_query(self.tls.clone())
            .await
            .map_err(|e| classify_error(&e, Phase::Connect, "the server"))
    }
}

struct Console {
    client: Client,
    notices: mpsc::Receiver<Notice>,
    status: TransactionStatus,
}

/// A console's connection, created lazily. The async mutex serialises runs;
/// the cancel token is reachable without it so a busy console can be cancelled.
#[derive(Default)]
struct ConsoleSlot {
    state: tokio::sync::Mutex<Option<Console>>,
    cancel: Mutex<Option<CancelToken>>,
}

pub struct PgSession {
    meta: SessionMeta,
    target: ConnectTarget,
    pool: Pool,
    consoles: Mutex<HashMap<String, Arc<ConsoleSlot>>>,
    closed: AtomicBool,
    cursor_seq: AtomicU64,
}

/// How a run failed: a driver error, or a cancel noticed between round trips
/// (nothing failed on the server, so the transaction state is unchanged).
enum RunError {
    Pg(tokio_postgres::Error),
    CancelledLocally,
}

impl From<tokio_postgres::Error> for RunError {
    fn from(err: tokio_postgres::Error) -> Self {
        RunError::Pg(err)
    }
}

/// A pooled connection used by a run. If the run is dropped before it
/// finishes (a timeout whose cancel the server ignored), the connection is
/// detached from the pool and closed instead of being reused mid-query.
struct Checkout(Option<Object>);

impl Checkout {
    fn client(&self) -> &Client {
        self.0.as_ref().expect("checked out")
    }

    /// The run finished: the connection goes back to the pool.
    fn release(&mut self) {
        self.0.take();
    }
}

impl Drop for Checkout {
    fn drop(&mut self) {
        if let Some(object) = self.0.take() {
            drop(Object::take(object));
        }
    }
}

/// The result of one statement of a simple-query run.
#[derive(Default)]
struct Segment {
    columns: Option<Vec<String>>,
    rows: Vec<Row>,
    /// Rows received (kept or not).
    seen: u64,
    /// The row count of the command tag.
    count: u64,
}

struct Exec {
    columns: Vec<ResultColumn>,
    rows: Vec<Row>,
    has_more: bool,
    tag: String,
    affected: Option<u64>,
}

fn result_column(column: &tokio_postgres::Column) -> ResultColumn {
    let ty = column.type_();
    ResultColumn {
        name: column.name().to_owned(),
        type_name: display_name(ty),
        type_oid: ty.oid(),
        category: category_of(ty),
        table_oid: column.table_oid(),
        column_id: column.column_id(),
    }
}

fn row_values(row: &SimpleQueryRow) -> Row {
    (0..row.len()).map(|i| row.get(i).map(str::to_owned)).collect()
}

/// Column types of `sql`, or `None` when it holds several statements.
async fn describe(client: &Client, sql: &str) -> Result<Option<Vec<ResultColumn>>, tokio_postgres::Error> {
    match client.prepare(sql).await {
        Ok(statement) => Ok(Some(statement.columns().iter().map(result_column).collect())),
        Err(err) if is_multiple_statements(&err) => Ok(None),
        Err(err) => Err(err),
    }
}

/// Runs `sql` with the simple query protocol, keeping at most `keep` rows of
/// the last row set (earlier row sets are dropped as soon as a new one starts).
async fn simple(client: &Client, sql: &str, keep: u64) -> Result<Vec<Segment>, tokio_postgres::Error> {
    let stream = client.simple_query_raw(sql).await?;
    pin_mut!(stream);
    let mut done: Vec<Segment> = Vec::new();
    let mut current = Segment::default();
    while let Some(message) = stream.next().await {
        match message? {
            SimpleQueryMessage::RowDescription(columns) => {
                for segment in &mut done {
                    segment.rows = Vec::new();
                }
                current.columns = Some(columns.iter().map(|c| c.name().to_owned()).collect());
            }
            SimpleQueryMessage::Row(row) => {
                current.seen += 1;
                if (current.rows.len() as u64) < keep {
                    current.rows.push(row_values(&row));
                }
            }
            SimpleQueryMessage::CommandComplete(count) => {
                current.count = count;
                done.push(std::mem::take(&mut current));
            }
            _ => {}
        }
    }
    Ok(done)
}

fn untyped(names: &[String]) -> Vec<ResultColumn> {
    names.iter().map(|n| ResultColumn::untyped(n.as_str())).collect()
}

/// Picks the returned result: the statement's own for a single statement,
/// else the last row set (or the last command when none returned rows).
fn build_exec(sql_text: &str, described: Option<Vec<ResultColumn>>, mut segments: Vec<Segment>, max_rows: u64) -> Exec {
    let single = described.is_some();
    let index = if single {
        segments.len().checked_sub(1)
    } else {
        segments.iter().rposition(|s| s.columns.is_some()).or(segments.len().checked_sub(1))
    };
    let statements = sql::split_statements(sql_text);
    let tag_sql = match index {
        Some(i) if !single && statements.len() == segments.len() => statements[i],
        _ if !single => statements.last().copied().unwrap_or(sql_text),
        _ => sql_text,
    };
    let segment = index.map(|i| std::mem::take(&mut segments[i])).unwrap_or_default();
    let columns = match (&segment.columns, described) {
        (Some(names), Some(typed)) if typed.len() == names.len() => typed,
        (Some(names), _) => untyped(names),
        (None, _) => Vec::new(),
    };
    let (tag, affected) = sql::command_tag(tag_sql, segment.count);
    Exec { columns, has_more: segment.seen > max_rows, rows: segment.rows, tag, affected }
}

async fn run_direct(client: &Client, sql_text: &str, max_rows: u64) -> Result<Exec, tokio_postgres::Error> {
    let described = describe(client, sql_text).await?;
    let segments = simple(client, sql_text, max_rows).await?;
    Ok(build_exec(sql_text, described, segments, max_rows))
}

fn read_only_error(violation: ReadOnlyViolation) -> AppError {
    let message = match violation {
        ReadOnlyViolation::Writes(keyword) => {
            format!("This connection is read-only, so DataDan didn't run this {keyword} statement.")
        }
        ReadOnlyViolation::LiftsReadOnly => {
            "This connection is read-only, and this statement would turn read-only mode off, so DataDan didn't run it."
                .to_owned()
        }
    };
    AppError::read_only(message).with_hint("Edit the connection and turn off read-only mode to make changes.")
}

/// Statements that drop tokio-postgres' cached type-lookup statements.
fn drops_prepared_statements(sql_text: &str) -> bool {
    sql::split_statements(sql_text)
        .iter()
        .any(|s| matches!(sql::analyze(s).keyword.as_str(), "discard" | "deallocate"))
}

impl PgSession {
    pub async fn open(params: ConnectParams) -> Result<Self, AppError> {
        let target = connect::target(&params)?;
        let manager = Manager::from_config(
            target.config.clone(),
            target.tls.clone(),
            ManagerConfig { recycling_method: RecyclingMethod::Fast },
        );
        let pool = Pool::builder(manager)
            .max_size(POOL_SIZE)
            .runtime(Runtime::Tokio1)
            .wait_timeout(Some(POOL_WAIT))
            .create_timeout(target.timeout)
            .recycle_timeout(Some(Duration::from_secs(5)))
            .build()
            .map_err(|e| AppError::internal("Couldn't create the connection pool.").with_detail(e.to_string()))?;
        let client = pool.get().await.map_err(|e| classify_pool_error(e, &target.endpoint))?;
        let row = client
            .query_one(
                "SELECT current_setting('server_version'), current_user::text, current_database()::text",
                &[],
            )
            .await
            .map_err(|e| classify_error(&e, Phase::Query, &target.endpoint))?;
        let meta = SessionMeta {
            server_version: row.try_get(0).unwrap_or_default(),
            user: row.try_get(1).unwrap_or_else(|_| params.user.clone()),
            database: row.try_get(2).unwrap_or_else(|_| params.database.clone()),
            read_only: params.read_only,
        };
        drop(client);
        Ok(PgSession {
            meta,
            target,
            pool,
            consoles: Mutex::new(HashMap::new()),
            closed: AtomicBool::new(false),
            cursor_seq: AtomicU64::new(0),
        })
    }

    fn ensure_open(&self) -> Result<(), AppError> {
        if self.closed.load(Ordering::SeqCst) { Err(AppError::not_connected()) } else { Ok(()) }
    }

    fn query_error(&self, err: &tokio_postgres::Error) -> AppError {
        classify_error(err, Phase::Query, &self.target.endpoint)
    }

    fn run_error(&self, err: RunError) -> AppError {
        match err {
            RunError::Pg(e) => self.query_error(&e),
            RunError::CancelledLocally => AppError::cancelled(),
        }
    }

    async fn pooled(&self) -> Result<Object, AppError> {
        self.ensure_open()?;
        self.pool.get().await.map_err(|e| classify_pool_error(e, &self.target.endpoint))
    }

    fn canceller(&self, token: CancelToken) -> Arc<dyn Canceller> {
        Arc::new(PgCanceller { token, tls: self.target.tls.clone() })
    }

    fn result(request: &RunRequest, exec: Exec, started: Instant, notices: Vec<Notice>, status: TransactionStatus) -> QueryResult {
        QueryResult {
            query_id: request.query_id.clone(),
            command_tag: exec.tag,
            columns: exec.columns,
            rows: exec.rows,
            has_more: exec.has_more,
            affected_rows: exec.affected,
            duration_ms: (started.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
            notices,
            transaction_status: status,
        }
    }

    async fn run_pool(&self, request: &RunRequest, control: &RunControl) -> Result<QueryResult, AppError> {
        if sql::split_statements(&request.sql).iter().any(|s| sql::analyze(s).is_transaction_control()) {
            return Err(AppError::invalid_input(
                "Transaction control statements run only in a console, where the transaction stays open between statements.",
            ));
        }
        let mut checkout = Checkout(Some(self.pooled().await?));
        let client = checkout.client();
        control.set_canceller(self.canceller(client.cancel_token()));
        let started = Instant::now();
        let outcome = if control.is_cancelled() {
            Err(RunError::CancelledLocally)
        } else {
            run_direct(client, &request.sql, request.max_rows).await.map_err(RunError::Pg)
        };
        control.clear_canceller();
        if drops_prepared_statements(&request.sql) {
            client.clear_type_cache();
        }
        checkout.release();
        let exec = outcome.map_err(|e| self.run_error(e))?;
        Ok(Self::result(request, exec, started, Vec::new(), TransactionStatus::Idle))
    }

    fn console_slot(&self, console_id: &str) -> Arc<ConsoleSlot> {
        self.consoles.lock().unwrap().entry(console_id.to_owned()).or_default().clone()
    }

    async fn open_console(&self) -> Result<Console, AppError> {
        let (tx, rx) = mpsc::channel(NOTICE_BUFFER);
        let client = connect::connect(&self.target, Some(tx)).await?;
        Ok(Console { client, notices: rx, status: TransactionStatus::Idle })
    }

    async fn run_console(&self, console_id: &str, request: &RunRequest, control: &RunControl) -> Result<QueryResult, AppError> {
        let slot = self.console_slot(console_id);
        let mut guard = slot.state.lock().await;
        // The run owns the console; if the run is dropped half-way (a timeout
        // whose cancel the server ignored), the connection is dropped with it
        // instead of being reused in an unknown state.
        let mut console = match guard.take() {
            Some(console) if !console.client.is_closed() => console,
            _ => {
                let console = self.open_console().await?;
                *slot.cancel.lock().unwrap() = Some(console.client.cancel_token());
                console
            }
        };
        while console.notices.try_recv().is_ok() {}
        control.set_canceller(self.canceller(console.client.cancel_token()));

        let started = Instant::now();
        let statements = sql::split_statements(&request.sql);
        let prev = console.status;
        let single = statements.len() <= 1;
        let outcome = if control.is_cancelled() {
            Err(RunError::CancelledLocally)
        } else if single && prev != TransactionStatus::Failed && sql::analyze(&request.sql).cursor_eligible {
            self.run_cursor(&console.client, &request.sql, request.max_rows, prev == TransactionStatus::InTransaction, control)
                .await
        } else {
            run_direct(&console.client, &request.sql, request.max_rows).await.map_err(RunError::Pg)
        };
        control.clear_canceller();

        let ok = outcome.is_ok();
        console.status = match &outcome {
            Err(RunError::CancelledLocally) => prev,
            _ if single => sql::next_status(prev, sql::analyze(&request.sql).tx, ok),
            _ => {
                let effects: Vec<TxEffect> = statements.iter().map(|s| sql::analyze(s).tx).collect();
                sql::next_status_batch(prev, &effects, ok)
            }
        };
        if drops_prepared_statements(&request.sql) {
            console.client.clear_type_cache();
        }
        let mut notices = Vec::new();
        while let Ok(notice) = console.notices.try_recv() {
            notices.push(notice);
        }
        let status = console.status;
        match outcome {
            Ok(exec) => {
                *guard = Some(console);
                Ok(Self::result(request, exec, started, notices, status))
            }
            Err(err) => {
                let error = self.run_error(err);
                if error.kind != ErrorKind::ConnectionLost && !console.client.is_closed() {
                    *guard = Some(console);
                }
                Err(error)
            }
        }
    }

    /// `DECLARE … CURSOR` + `FETCH maxRows+1`, in a transaction of its own
    /// when the console is idle, or inside the user's transaction (with a
    /// savepoint around DECLARE so a refused DECLARE doesn't abort it).
    async fn run_cursor(
        &self,
        client: &Client,
        sql_text: &str,
        max_rows: u64,
        in_transaction: bool,
        control: &RunControl,
    ) -> Result<Exec, RunError> {
        let Some(columns) = describe(client, sql_text).await? else {
            return Ok(run_direct(client, sql_text, max_rows).await?);
        };
        if control.is_cancelled() {
            return Err(RunError::CancelledLocally);
        }
        let cursor = format!("datadan_cursor_{}", self.cursor_seq.fetch_add(1, Ordering::Relaxed));
        let declare = format!("DECLARE {cursor} NO SCROLL CURSOR FOR {}\n", sql::trim_trailing(sql_text));
        let setup = if in_transaction {
            format!("SAVEPOINT {CURSOR_SAVEPOINT};\n{declare}")
        } else {
            format!("BEGIN;\n{declare}")
        };
        if let Err(err) = client.batch_execute(&setup).await {
            if err.as_db_error().is_none() {
                return Err(RunError::Pg(err));
            }
            let undo = if in_transaction {
                format!("ROLLBACK TO SAVEPOINT {CURSOR_SAVEPOINT}; RELEASE SAVEPOINT {CURSOR_SAVEPOINT}")
            } else {
                "ROLLBACK".to_owned()
            };
            client.batch_execute(&undo).await?;
            if err.code() == Some(&SqlState::QUERY_CANCELED) || control.is_cancelled() {
                return Err(RunError::CancelledLocally);
            }
            // DECLARE refused the statement (e.g. a data-modifying WITH): run it as is.
            let segments = simple(client, sql_text, max_rows).await?;
            return Ok(build_exec(sql_text, Some(columns), segments, max_rows));
        }
        let release = if in_transaction { format!("RELEASE SAVEPOINT {CURSOR_SAVEPOINT};\n") } else { String::new() };
        let finish = if in_transaction { format!("CLOSE {cursor}") } else { format!("CLOSE {cursor};\nCOMMIT") };
        if control.is_cancelled() {
            client.batch_execute(&format!("{release}{finish}")).await?;
            return Err(RunError::CancelledLocally);
        }
        let fetch_count = max_rows.saturating_add(1);
        let batch = format!("{release}FETCH FORWARD {fetch_count} FROM {cursor};\n{finish}");
        match simple(client, &batch, fetch_count).await {
            Ok(segments) => {
                let segment = segments.into_iter().find(|s| s.columns.is_some()).unwrap_or_default();
                let names = segment.columns.unwrap_or_default();
                let mut rows = segment.rows;
                let has_more = rows.len() as u64 > max_rows;
                rows.truncate(usize::try_from(max_rows).unwrap_or(usize::MAX));
                let columns = if columns.len() == names.len() { columns } else { untyped(&names) };
                let (tag, affected) = sql::command_tag(sql_text, rows.len() as u64);
                Ok(Exec { columns, rows, has_more, tag, affected })
            }
            Err(err) => {
                if !in_transaction && !err.is_closed() {
                    let _ = client.batch_execute("ROLLBACK").await;
                }
                Err(RunError::Pg(err))
            }
        }
    }

    /// Closes a console: drops its connection now, or cancels the run holding it
    /// (the connection then closes when that run ends).
    async fn shutdown_console(&self, slot: Arc<ConsoleSlot>) {
        match slot.state.try_lock() {
            Ok(mut guard) => {
                *guard = None;
            }
            Err(_) => {
                let token = slot.cancel.lock().unwrap().clone();
                if let Some(token) = token {
                    let _ = token.cancel_query(self.target.tls.clone()).await;
                }
            }
        }
    }

    /// Ends a transaction on a pooled connection after a failure; a connection
    /// that can't roll back is removed from the pool.
    async fn abandon(client: Object) {
        if client.batch_execute("ROLLBACK").await.is_err() {
            drop(Object::take(client));
        }
    }
}

#[async_trait]
impl Session for PgSession {
    fn meta(&self) -> &SessionMeta {
        &self.meta
    }

    async fn query_read_only(&self, query: ReadOnlyQuery, control: Arc<RunControl>) -> Result<Rows, AppError> {
        use crate::driver::Driver;
        super::PostgresDriver.validate_read_only(&query)?;
        let deadline = query.deadline;
        match self.bounded(Operation::Query(query), control, deadline).await? {
            Response::Query(rows) => Ok(rows),
            _ => unreachable!("query returned catalog data"),
        }
    }

    async fn catalog_read_only(&self, catalog: Catalog, control: Arc<RunControl>, deadline: tokio::time::Instant) -> Result<Response, AppError> {
        self.bounded(Operation::Catalog(catalog), control, deadline).await
    }

    async fn databases(&self) -> Result<Vec<DatabaseInfo>, AppError> {
        let client = self.pooled().await?;
        catalog::databases(&client).await
    }

    async fn schemas(&self) -> Result<Vec<SchemaInfo>, AppError> {
        let client = self.pooled().await?;
        catalog::schemas(&client).await
    }

    async fn objects(&self, schema: &str) -> Result<Vec<ObjectInfo>, AppError> {
        let client = self.pooled().await?;
        catalog::objects(&client, schema).await
    }

    async fn details(&self, object: &ObjectRef) -> Result<ObjectDetails, AppError> {
        let client = self.pooled().await?;
        catalog::details(&client, object).await
    }

    async fn diagram(&self, schema: &str) -> Result<DiagramCatalog, AppError> {
        let client = self.pooled().await?;
        catalog::diagram(&client, schema).await
    }

    async fn completion(&self) -> Result<CompletionCatalog, AppError> {
        let client = self.pooled().await?;
        catalog::completion(&client).await
    }

    async fn run(&self, request: RunRequest, control: Arc<RunControl>) -> Result<QueryResult, AppError> {
        self.ensure_open()?;
        if sql::split_statements(&request.sql).is_empty() {
            return Err(AppError::invalid_input("There is no statement to run."));
        }
        if sql::uses_copy_stream(&request.sql) {
            return Err(AppError::invalid_input(
                "COPY … FROM STDIN and COPY … TO STDOUT can't run here. Use Export to save query results to a file.",
            ));
        }
        if self.meta.read_only
            && let Some(violation) = sql::read_only_violation(&request.sql)
        {
            return Err(read_only_error(violation));
        }
        match &request.target {
            RunTarget::Pool => self.run_pool(&request, &control).await,
            RunTarget::Console(console_id) => self.run_console(console_id, &request, &control).await,
        }
    }

    async fn console_transaction(&self, console_id: &str, action: TransactionAction) -> Result<TransactionStatus, AppError> {
        self.ensure_open()?;
        let slot = self.consoles.lock().unwrap().get(console_id).cloned();
        let Some(slot) = slot else { return Ok(TransactionStatus::Idle) };
        let mut guard = slot.state.lock().await;
        let Some(console) = guard.as_mut() else { return Ok(TransactionStatus::Idle) };
        let statement = match action {
            TransactionAction::Commit => "COMMIT",
            TransactionAction::Rollback => "ROLLBACK",
        };
        match console.client.batch_execute(statement).await {
            Ok(()) => {
                console.status = TransactionStatus::Idle;
                Ok(TransactionStatus::Idle)
            }
            Err(err) => {
                let error = self.query_error(&err);
                if error.kind == ErrorKind::ConnectionLost || console.client.is_closed() {
                    *guard = None;
                } else {
                    // A failed COMMIT still ends the transaction.
                    console.status = TransactionStatus::Idle;
                }
                Err(error)
            }
        }
    }

    async fn console_close(&self, console_id: &str) -> Result<(), AppError> {
        let slot = self.consoles.lock().unwrap().remove(console_id);
        if let Some(slot) = slot {
            self.shutdown_console(slot).await;
        }
        Ok(())
    }

    async fn apply_edits(&self, statements: &[EditStatement]) -> Result<Vec<u64>, AppError> {
        self.ensure_open()?;
        if self.meta.read_only {
            return Err(AppError::read_only("This connection is read-only, so edits can't be saved.")
                .with_hint("Edit the connection and turn off read-only mode to make changes."));
        }
        let mut expected = Vec::with_capacity(statements.len());
        for (i, statement) in statements.iter().enumerate() {
            let parts = sql::split_statements(&statement.sql);
            if parts.len() != 1 {
                return Err(AppError::invalid_input("Each edit must be exactly one SQL statement.").with_statement_index(i));
            }
            if sql::analyze(parts[0]).is_transaction_control() {
                return Err(AppError::invalid_input("Edits can't contain transaction control statements.")
                    .with_statement_index(i));
            }
            let rows = statement
                .expected_rows
                .map(|v| non_negative_int(v, "expectedRows"))
                .transpose()
                .map_err(|e| e.with_statement_index(i))?;
            expected.push(rows);
        }
        if statements.is_empty() {
            return Ok(Vec::new());
        }
        let client = self.pooled().await?;
        client.batch_execute("BEGIN").await.map_err(|e| self.query_error(&e))?;
        let mut counts = Vec::with_capacity(statements.len());
        for (i, statement) in statements.iter().enumerate() {
            let failure = match simple(&client, &statement.sql, 0).await {
                Ok(segments) => {
                    let changed = segments.last().map(|s| s.count).unwrap_or(0);
                    match expected[i] {
                        Some(want) if want != changed => Some(
                            AppError::invalid_input(format!(
                                "Expected to change {want} {} but {changed} changed. Nothing was saved.",
                                if want == 1 { "row" } else { "rows" }
                            ))
                            .with_statement_index(i),
                        ),
                        _ => {
                            counts.push(changed);
                            None
                        }
                    }
                }
                Err(err) => Some(self.query_error(&err).with_statement_index(i)),
            };
            if let Some(error) = failure {
                Self::abandon(client).await;
                return Err(error);
            }
        }
        if let Err(err) = client.batch_execute("COMMIT").await {
            let error = self.query_error(&err);
            Self::abandon(client).await;
            return Err(error);
        }
        Ok(counts)
    }

    async fn export(
        &self,
        sql_text: &str,
        format: ExportFormat,
        out: &mut (dyn AsyncWrite + Unpin + Send),
    ) -> Result<u64, AppError> {
        self.ensure_open()?;
        if sql::split_statements(sql_text).len() != 1 {
            return Err(AppError::invalid_input("Export runs exactly one query."));
        }
        if self.meta.read_only
            && let Some(violation) = sql::read_only_violation(sql_text)
        {
            return Err(read_only_error(violation));
        }
        let body = sql::trim_trailing(sql_text);
        let client = self.pooled().await?;
        match format {
            ExportFormat::Csv => {
                let copy = format!("COPY ({body}\n) TO STDOUT WITH (FORMAT csv, HEADER true)");
                let stream = client.copy_out(copy.as_str()).await.map_err(|e| self.query_error(&e))?;
                pin_mut!(stream);
                let mut counter = CsvRecordCounter::default();
                while let Some(chunk) = stream.next().await {
                    let chunk = chunk.map_err(|e| self.query_error(&e))?;
                    counter.feed(&chunk);
                    out.write_all(&chunk).await.map_err(write_error)?;
                }
                Ok(counter.records().saturating_sub(1))
            }
            ExportFormat::Json => {
                let columns = describe(&client, body)
                    .await
                    .map_err(|e| self.query_error(&e))?
                    .ok_or_else(|| AppError::invalid_input("Export runs exactly one query."))?;
                let cursor = "datadan_export";
                if let Err(err) = client.batch_execute(&format!("BEGIN;\nDECLARE {cursor} NO SCROLL CURSOR FOR {body}\n")).await {
                    let error = self.query_error(&err);
                    Self::abandon(client).await;
                    return Err(error);
                }
                let written = async {
                    let mut writer = JsonArrayWriter::new(&columns);
                    writer.begin(out).await?;
                    loop {
                        let segments = simple(&client, &format!("FETCH FORWARD {EXPORT_BATCH} FROM {cursor}"), EXPORT_BATCH)
                            .await
                            .map_err(|e| self.query_error(&e))?;
                        let rows = segments.into_iter().next().map(|s| s.rows).unwrap_or_default();
                        for row in &rows {
                            writer.write_row(out, row).await?;
                        }
                        if (rows.len() as u64) < EXPORT_BATCH {
                            break;
                        }
                    }
                    writer.finish(out).await?;
                    Ok::<u64, AppError>(writer.rows())
                }
                .await;
                match written {
                    Ok(rows) => {
                        client.batch_execute(&format!("CLOSE {cursor};\nCOMMIT")).await.map_err(|e| self.query_error(&e))?;
                        Ok(rows)
                    }
                    Err(error) => {
                        Self::abandon(client).await;
                        Err(error)
                    }
                }
            }
        }
    }

    async fn close(&self) {
        self.closed.store(true, Ordering::SeqCst);
        let slots: Vec<Arc<ConsoleSlot>> = self.consoles.lock().unwrap().drain().map(|(_, slot)| slot).collect();
        for slot in slots {
            self.shutdown_console(slot).await;
        }
        self.pool.close();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn seg(columns: Option<&[&str]>, rows: usize, count: u64) -> Segment {
        Segment {
            columns: columns.map(|c| c.iter().map(|s| s.to_string()).collect()),
            rows: (0..rows).map(|i| vec![Some(i.to_string())]).collect(),
            seen: rows as u64,
            count,
        }
    }

    #[test]
    fn multi_statement_returns_the_last_row_set() {
        let exec = build_exec(
            "SELECT 1 AS a; SELECT 2 AS b; UPDATE t SET x = 1",
            None,
            vec![seg(Some(&["a"]), 0, 1), seg(Some(&["b"]), 1, 1), seg(None, 0, 4)],
            10,
        );
        assert_eq!(exec.columns.len(), 1);
        assert_eq!(exec.columns[0].name, "b");
        assert_eq!(exec.columns[0].type_name, "unknown");
        assert_eq!(exec.tag, "SELECT 1");
        assert_eq!(exec.rows.len(), 1);

        let exec = build_exec("UPDATE t SET x = 1; DELETE FROM t", None, vec![seg(None, 0, 2), seg(None, 0, 3)], 10);
        assert_eq!((exec.tag.as_str(), exec.affected), ("DELETE 3", Some(3)));
        assert!(exec.columns.is_empty());
    }

    #[test]
    fn single_statement_uses_described_types_and_counts_more() {
        let typed = vec![ResultColumn { type_name: "int4".into(), ..ResultColumn::untyped("a") }];
        let mut segment = seg(Some(&["a"]), 3, 5);
        segment.seen = 5;
        let exec = build_exec("SELECT a FROM t", Some(typed), vec![segment], 3);
        assert_eq!(exec.columns[0].type_name, "int4");
        assert!(exec.has_more);
        assert_eq!(exec.tag, "SELECT 5");
        // A column count mismatch falls back to untyped names.
        let exec = build_exec("FETCH 1 FROM c", Some(vec![]), vec![seg(Some(&["x"]), 1, 1)], 10);
        assert_eq!(exec.columns[0].type_name, "unknown");
    }
}
