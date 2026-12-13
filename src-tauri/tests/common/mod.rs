//! Shared helpers for the integration tests: one Postgres 16 container per
//! test file, a fresh `AppCore` (temp data dir + in-memory secret store) per
//! case, and a tiny harness that runs the cases of a file concurrently.

#![allow(dead_code)]

use std::future::Future;
use std::pin::Pin;
use std::sync::Arc;

use datadan_lib::app::AppCore;
use datadan_lib::error::AppError;
use datadan_lib::model::*;
use datadan_lib::secrets::{MemorySecretStore, Secret};
use testcontainers_modules::postgres::Postgres;
use testcontainers_modules::testcontainers::runners::AsyncRunner;
use testcontainers_modules::testcontainers::{ContainerAsync, ImageExt};

pub const USER: &str = "datadan";
pub const PASSWORD: &str = "s3cret-Pw!";
pub const DB: &str = "app";
pub const HOST: &str = "127.0.0.1";

const SNAKEOIL: [&str; 6] = [
    "-c",
    "ssl=on",
    "-c",
    "ssl_cert_file=/etc/ssl/certs/ssl-cert-snakeoil.pem",
    "-c",
    "ssl_key_file=/etc/ssl/private/ssl-cert-snakeoil.key",
];

/// Only local socket connections (used by the image's init scripts) and TLS TCP connections.
const HBA_SSL_ONLY: &str = "local all all trust\nhostssl all all all scram-sha-256\n";

pub enum Server {
    /// SSL on (snakeoil cert); plain and TLS connections both allowed.
    Ssl,
    /// SSL on and pg_hba only accepts `hostssl`.
    SslOnly,
}

pub struct Pg {
    pub container: ContainerAsync<Postgres>,
    pub port: u16,
}

pub async fn start(server: Server) -> Pg {
    let mut cmd: Vec<String> = vec!["-c".into(), "fsync=off".into()];
    cmd.extend(SNAKEOIL.iter().map(|s| s.to_string()));
    let mut request = Postgres::default()
        .with_user(USER)
        .with_password(PASSWORD)
        .with_db_name(DB)
        .with_tag("16");
    if let Server::SslOnly = server {
        request = request.with_copy_to("/etc/datadan/pg_hba.conf", HBA_SSL_ONLY.as_bytes().to_vec());
        cmd.extend(["-c".to_string(), "hba_file=/etc/datadan/pg_hba.conf".to_string()]);
    }
    let container = request.with_cmd(cmd).start().await.expect("start postgres:16 (is Docker running?)");
    let port = container.get_host_port_ipv4(5432).await.expect("mapped port");
    Pg { container, port }
}

/// Runs SQL as the superuser over a plain connection (fixtures).
pub async fn exec(port: u16, sql: &str) {
    let (client, connection) = tokio_postgres::connect(
        &format!("host={HOST} port={port} user={USER} password={PASSWORD} dbname={DB} sslmode=disable"),
        tokio_postgres::NoTls,
    )
    .await
    .expect("fixture connection");
    tokio::spawn(connection);
    client.batch_execute(sql).await.expect("fixture SQL");
}

pub struct Ctx {
    pub core: AppCore,
    pub secrets: Arc<MemorySecretStore>,
    pub dir: tempfile::TempDir,
    pub port: u16,
}

pub fn ctx(port: u16) -> Ctx {
    let dir = tempfile::tempdir().unwrap();
    let secrets = Arc::new(MemorySecretStore::new());
    let core = AppCore::new(dir.path().to_path_buf(), secrets.clone());
    Ctx { core, secrets, dir, port }
}

pub fn profile(id: &str, port: u16, mode: SslMode) -> ConnectionProfileInput {
    ConnectionProfileInput {
        id: id.into(),
        project_id: DEFAULT_PROJECT_ID.into(),
        engine: Engine::Postgres,
        name: format!("Test {id}"),
        color: ColorTag::Teal,
        host: HOST.into(),
        port: port.into(),
        database: DB.into(),
        user: USER.into(),
        ssl: SslSettings { mode, ca_cert_path: None },
        connect_timeout_sec: 10,
        environment: None,
        read_only: false,
        transport: Transport::Direct,
    }
}

pub fn set(password: &str) -> PasswordChange {
    PasswordChange::Set { value: Secret::new(password) }
}

impl Ctx {
    pub async fn save(&self, profile: ConnectionProfileInput, password: PasswordChange) -> ConnectionProfile {
        self.core
            .connections_save(SaveConnectionRequest { cli_access: None, profile, password })
            .await
            .expect("save profile")
    }

    /// Saves a profile with the right password and opens a session.
    pub async fn session(&self, id: &str, mode: SslMode, read_only: bool) -> SessionInfo {
        let mut p = profile(id, self.port, mode);
        p.read_only = read_only;
        self.save(p, set(PASSWORD)).await;
        self.core
            .session_open(SessionOpenRequest { connection_id: id.into(), database: None })
            .await
            .expect("open session")
    }

    pub async fn run_with(
        &self,
        session: &SessionInfo,
        query_id: &str,
        sql: &str,
        max_rows: u64,
        timeout_ms: u64,
        target: QueryTarget,
    ) -> Result<QueryResult, AppError> {
        self.core
            .query_run(QueryRunRequest {
                session_id: session.session_id.clone(),
                query_id: query_id.into(),
                sql: sql.into(),
                max_rows: max_rows as f64,
                timeout_ms: timeout_ms as f64,
                target,
            })
            .await
    }

    pub async fn console(&self, session: &SessionInfo, sql: &str) -> Result<QueryResult, AppError> {
        self.run_with(session, &uuid(), sql, 1000, 0, console("c1")).await
    }

    pub async fn pool(&self, session: &SessionInfo, sql: &str) -> Result<QueryResult, AppError> {
        self.run_with(session, &uuid(), sql, 1000, 0, QueryTarget::Pool).await
    }

    /// The single value of a one-row, one-column pool query.
    pub async fn scalar(&self, session: &SessionInfo, sql: &str) -> Option<String> {
        let result = self.pool(session, sql).await.expect("scalar query");
        result.rows[0][0].clone()
    }
}

pub fn console(id: &str) -> QueryTarget {
    QueryTarget::Console { console_id: id.into() }
}

pub fn uuid() -> String {
    format!("q-{}", uuid::Uuid::new_v4())
}

pub type Case = (&'static str, Pin<Box<dyn Future<Output = ()> + Send>>);

#[macro_export]
macro_rules! case {
    ($f:ident, $port:expr) => {
        (stringify!($f), Box::pin($f($port)) as std::pin::Pin<Box<dyn std::future::Future<Output = ()> + Send>>)
    };
}

/// Runs all cases concurrently against the shared container and reports each one.
pub async fn run_cases(cases: Vec<Case>) {
    let total = cases.len();
    let handles: Vec<_> = cases.into_iter().map(|(name, case)| (name, tokio::spawn(case))).collect();
    let mut failed = Vec::new();
    for (name, handle) in handles {
        match handle.await {
            Ok(()) => eprintln!("    case {name} ... ok"),
            Err(err) => {
                eprintln!("    case {name} ... FAILED: {err}");
                failed.push(name);
            }
        }
    }
    eprintln!("    {} cases: {} passed, {} failed", total, total - failed.len(), failed.len());
    assert!(failed.is_empty(), "failed cases: {failed:?}");
}
