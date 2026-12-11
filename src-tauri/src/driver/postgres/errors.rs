//! tokio-postgres errors → [`AppError`].
//!
//! Classification works on [`ErrorFacts`] (plain data extracted from the error
//! chain) so it can be unit-tested without a server. Messages are built from
//! server fields, IO error kinds and fixed sentences; they never contain a
//! password or a connection string.

use std::error::Error as StdError;
use std::io;

use deadpool_postgres::{PoolError, TimeoutType};
use tokio_postgres::error::ErrorPosition;

use crate::error::{AppError, ErrorKind};
use crate::model::Notice;

/// The fields of a server error (`ErrorResponse`).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ServerError {
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
    pub hint: Option<String>,
    /// 1-based character position in the statement.
    pub position: Option<u32>,
}

/// Everything classification needs from an error chain.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct ErrorFacts {
    pub server: Option<ServerError>,
    /// The top-level description, e.g. "error connecting to server".
    pub top: String,
    /// Descriptions of the causes, outermost first.
    pub causes: Vec<String>,
    pub io_kind: Option<io::ErrorKind>,
    pub closed: bool,
}

impl ErrorFacts {
    pub fn from_error(err: &tokio_postgres::Error) -> Self {
        let server = err.as_db_error().map(|db| ServerError {
            code: db.code().code().to_owned(),
            message: db.message().to_owned(),
            detail: db.detail().map(str::to_owned),
            hint: db.hint().map(str::to_owned),
            position: match db.position() {
                Some(ErrorPosition::Original(p)) => Some(*p),
                _ => None,
            },
        });
        let mut causes = Vec::new();
        let mut io_kind = None;
        let mut source = err.source();
        while let Some(cause) = source {
            if let Some(io) = cause.downcast_ref::<io::Error>() {
                io_kind.get_or_insert(io.kind());
            }
            causes.push(cause.to_string());
            source = cause.source();
        }
        ErrorFacts { server, top: err.to_string(), causes, io_kind, closed: err.is_closed() }
    }

    fn cause_text(&self) -> String {
        self.causes.join(": ")
    }
}

/// Where the error happened: while connecting (startup, TLS, auth) or on an open connection.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Phase {
    Connect,
    Query,
}

/// "Password authentication failed for user "x"." from a server message.
fn sentence(text: &str) -> String {
    let mut chars = text.trim().chars();
    let mut out = match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect::<String>(),
        None => String::new(),
    };
    if !out.ends_with(['.', '!', '?']) {
        out.push('.');
    }
    out
}

fn server_error(kind: ErrorKind, message: String, s: &ServerError) -> AppError {
    AppError {
        kind,
        message,
        detail: s.detail.clone(),
        hint: s.hint.clone(),
        code: Some(s.code.clone()),
        position: s.position,
        statement_index: None,
    }
}

fn classify_server(s: &ServerError) -> AppError {
    match s.code.as_str() {
        "28000" if s.message.contains("no encryption") => AppError {
            kind: ErrorKind::TlsRequired,
            message: "The server only accepts encrypted (SSL) connections from this client.".into(),
            detail: Some(s.message.clone()),
            hint: Some("Set SSL mode to require (or verify-ca / verify-full) and try again.".into()),
            code: Some(s.code.clone()),
            position: None,
            statement_index: None,
        },
        "28P01" | "28000" => server_error(ErrorKind::Auth, sentence(&s.message), s),
        "3D000" => server_error(ErrorKind::DatabaseNotFound, sentence(&s.message), s),
        "57014" => server_error(ErrorKind::Cancelled, "The query was cancelled.".into(), s),
        "25006" => server_error(ErrorKind::ReadOnly, sentence(&s.message), s),
        "57P01" | "57P02" => server_error(ErrorKind::ConnectionLost, sentence(&s.message), s),
        "57P03" => server_error(ErrorKind::Unreachable, sentence(&s.message), s),
        "25P02" => {
            let mut err = server_error(ErrorKind::Query, s.message.clone(), s);
            err.hint.get_or_insert_with(|| {
                "An earlier statement failed, so the transaction is aborted. Roll back to continue."
                    .into()
            });
            err
        }
        _ => server_error(ErrorKind::Query, s.message.clone(), s),
    }
}

fn is_dns_failure(text: &str) -> bool {
    let t = text.to_ascii_lowercase();
    [
        "failed to lookup address",
        "nodename nor servname",
        "name or service not known",
        "no such host",
        "temporary failure in name resolution",
        "no address associated",
        "invalid hostname",
    ]
    .iter()
    .any(|needle| t.contains(needle))
}

/// Turns error facts into an `AppError`. `endpoint` (`host:port`) is used in
/// connection messages.
pub fn classify(f: &ErrorFacts, phase: Phase, endpoint: &str) -> AppError {
    if let Some(server) = &f.server {
        return classify_server(server);
    }
    if f.closed {
        return AppError::new(ErrorKind::ConnectionLost, "The connection to the server was closed.")
            .with_hint("Reconnect and try again.");
    }
    let causes = f.cause_text();
    if f.top == "error performing TLS handshake" {
        if causes.contains("server does not support TLS") {
            return AppError::new(ErrorKind::Tls, format!("The server at {endpoint} doesn't support SSL connections."))
                .with_hint("Set SSL mode to prefer or disable, or enable SSL on the server.");
        }
        let reason = if causes.is_empty() { "the TLS handshake failed".to_owned() } else { causes };
        return AppError::new(ErrorKind::Tls, format!("Couldn't establish a secure connection to {endpoint}."))
            .with_detail(reason)
            .with_hint("Check the SSL mode and the CA certificate. verify-full also checks the host name.");
    }
    if f.top == "invalid configuration" && causes.contains("password missing") {
        return AppError::new(
            ErrorKind::Auth,
            "The server asked for a password, but none is saved for this connection.",
        )
        .with_hint("Edit the connection and enter the password.");
    }
    if f.top == "authentication error" {
        return AppError::new(ErrorKind::Auth, "Authentication with the server failed.").with_detail(causes);
    }
    if f.top == "timeout waiting for server" {
        return AppError::new(ErrorKind::Timeout, format!("Timed out waiting for {endpoint}."));
    }
    if is_dns_failure(&causes) {
        let host = endpoint.rsplit_once(':').map(|(h, _)| h).unwrap_or(endpoint);
        return AppError::new(ErrorKind::Unreachable, format!("Couldn't find the host {host}."))
            .with_detail(causes)
            .with_hint("Check the host name and your network or VPN connection.");
    }
    if let Some(kind) = f.io_kind {
        use io::ErrorKind as K;
        match kind {
            K::TimedOut => {
                return AppError::new(ErrorKind::Timeout, format!("Timed out connecting to {endpoint}."))
                    .with_hint("Check the host and port, the network, or raise the connect timeout.");
            }
            K::ConnectionRefused => {
                return AppError::new(ErrorKind::Unreachable, format!("{endpoint} refused the connection."))
                    .with_detail(causes)
                    .with_hint("Check that the server is running and accepts TCP connections on this port.");
            }
            K::HostUnreachable | K::NetworkUnreachable | K::AddrNotAvailable | K::NetworkDown => {
                return AppError::new(ErrorKind::Unreachable, format!("Can't reach {endpoint}."))
                    .with_detail(causes)
                    .with_hint("Check the host, your network or VPN connection, and any firewall.");
            }
            K::ConnectionReset | K::ConnectionAborted | K::BrokenPipe | K::UnexpectedEof | K::NotConnected => {
                return match phase {
                    Phase::Query => AppError::new(ErrorKind::ConnectionLost, "The connection to the server was lost.")
                        .with_detail(causes)
                        .with_hint("Reconnect and try again."),
                    Phase::Connect => AppError::new(
                        ErrorKind::Unreachable,
                        format!("{endpoint} closed the connection while it was being set up."),
                    )
                    .with_detail(causes)
                    .with_hint("Check that the port belongs to a PostgreSQL server and that the SSL mode matches the server."),
                };
            }
            _ => {}
        }
    }
    match phase {
        Phase::Connect if f.top == "error connecting to server" => {
            AppError::new(ErrorKind::Unreachable, format!("Couldn't connect to {endpoint}.")).with_detail(causes)
        }
        Phase::Query if f.top == "error communicating with the server" => {
            AppError::new(ErrorKind::ConnectionLost, "The connection to the server was lost.").with_detail(causes)
        }
        _ => {
            let detail = if causes.is_empty() { f.top.clone() } else { format!("{}: {causes}", f.top) };
            AppError::internal("The database driver reported an unexpected error.").with_detail(detail)
        }
    }
}

pub fn classify_error(err: &tokio_postgres::Error, phase: Phase, endpoint: &str) -> AppError {
    classify(&ErrorFacts::from_error(err), phase, endpoint)
}

/// Errors from the session pool (waiting for a free connection, creating one).
pub fn classify_pool_error(err: PoolError, endpoint: &str) -> AppError {
    match err {
        PoolError::Backend(e) => classify_error(&e, Phase::Connect, endpoint),
        PoolError::Timeout(TimeoutType::Wait) => AppError::new(
            ErrorKind::Timeout,
            "All connections of this session are busy. Try again when a running query finishes.",
        ),
        PoolError::Timeout(_) => AppError::new(ErrorKind::Timeout, format!("Timed out connecting to {endpoint}.")),
        PoolError::Closed => AppError::not_connected(),
        other => AppError::internal("The connection pool failed.").with_detail(other.to_string()),
    }
}

/// Whether a prepare failed only because the text holds several statements.
pub fn is_multiple_statements(err: &tokio_postgres::Error) -> bool {
    err.as_db_error()
        .is_some_and(|db| db.code().code() == "42601" && db.message().contains("multiple commands"))
}

pub fn notice_from(db: &tokio_postgres::error::DbError) -> Notice {
    Notice {
        severity: db.severity().to_owned(),
        code: db.code().code().to_owned(),
        message: db.message().to_owned(),
        detail: db.detail().map(str::to_owned),
        hint: db.hint().map(str::to_owned),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const EP: &str = "db.example.com:5432";

    fn server(code: &str, message: &str) -> ErrorFacts {
        ErrorFacts {
            server: Some(ServerError { code: code.into(), message: message.into(), ..Default::default() }),
            top: "db error".into(),
            ..Default::default()
        }
    }

    fn io(top: &str, kind: io::ErrorKind, cause: &str) -> ErrorFacts {
        ErrorFacts { top: top.into(), causes: vec![cause.into()], io_kind: Some(kind), ..Default::default() }
    }

    #[test]
    fn server_codes() {
        let e = classify(&server("28P01", "password authentication failed for user \"app\""), Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Auth);
        assert_eq!(e.message, "Password authentication failed for user \"app\".");
        assert_eq!(e.code.as_deref(), Some("28P01"));

        let msg = "no pg_hba.conf entry for host \"10.0.0.1\", user \"app\", database \"db\", no encryption";
        let e = classify(&server("28000", msg), Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::TlsRequired);
        assert_eq!(e.detail.as_deref(), Some(msg));

        let e = classify(&server("28000", "role \"x\" does not exist"), Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Auth);
        assert_eq!(classify(&server("3D000", "database \"nope\" does not exist"), Phase::Connect, EP).kind, ErrorKind::DatabaseNotFound);
        assert_eq!(classify(&server("57014", "canceling statement due to user request"), Phase::Query, EP).kind, ErrorKind::Cancelled);
        assert_eq!(classify(&server("25006", "cannot execute INSERT in a read-only transaction"), Phase::Query, EP).kind, ErrorKind::ReadOnly);
        assert_eq!(classify(&server("57P01", "terminating connection due to administrator command"), Phase::Query, EP).kind, ErrorKind::ConnectionLost);
        let aborted = classify(&server("25P02", "current transaction is aborted"), Phase::Query, EP);
        assert_eq!(aborted.kind, ErrorKind::Query);
        assert!(aborted.hint.is_some());
    }

    #[test]
    fn query_errors_keep_server_fields() {
        let facts = ErrorFacts {
            server: Some(ServerError {
                code: "42601".into(),
                message: "syntax error at or near \"FRM\"".into(),
                detail: Some("d".into()),
                hint: Some("h".into()),
                position: Some(10),
            }),
            top: "db error".into(),
            ..Default::default()
        };
        let e = classify(&facts, Phase::Query, EP);
        assert_eq!(e.kind, ErrorKind::Query);
        assert_eq!(e.message, "syntax error at or near \"FRM\"");
        assert_eq!((e.position, e.detail.as_deref(), e.hint.as_deref()), (Some(10), Some("d"), Some("h")));
    }

    #[test]
    fn network_errors() {
        let e = classify(&io("error connecting to server", io::ErrorKind::ConnectionRefused, "Connection refused (os error 61)"), Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Unreachable);
        assert!(e.message.contains(EP));

        let e = classify(&io("error connecting to server", io::ErrorKind::TimedOut, "connection timed out"), Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Timeout);

        let dns = ErrorFacts {
            top: "error connecting to server".into(),
            causes: vec!["failed to lookup address information: nodename nor servname provided, or not known".into()],
            io_kind: Some(io::ErrorKind::Other),
            ..Default::default()
        };
        let e = classify(&dns, Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Unreachable);
        assert_eq!(e.message, "Couldn't find the host db.example.com.");

        let e = classify(&io("error communicating with the server", io::ErrorKind::ConnectionReset, "reset"), Phase::Query, EP);
        assert_eq!(e.kind, ErrorKind::ConnectionLost);
        let e = classify(&io("error communicating with the server", io::ErrorKind::UnexpectedEof, "eof"), Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Unreachable);

        let closed = ErrorFacts { top: "connection closed".into(), closed: true, ..Default::default() };
        assert_eq!(classify(&closed, Phase::Query, EP).kind, ErrorKind::ConnectionLost);
    }

    #[test]
    fn tls_errors() {
        let no_tls = ErrorFacts {
            top: "error performing TLS handshake".into(),
            causes: vec!["server does not support TLS".into()],
            ..Default::default()
        };
        let e = classify(&no_tls, Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Tls);
        assert!(e.hint.unwrap().contains("prefer or disable"));

        let verify = ErrorFacts {
            top: "error performing TLS handshake".into(),
            causes: vec!["certificate verify failed".into()],
            ..Default::default()
        };
        let e = classify(&verify, Phase::Connect, EP);
        assert_eq!(e.kind, ErrorKind::Tls);
        assert_eq!(e.detail.as_deref(), Some("certificate verify failed"));
    }

    #[test]
    fn auth_without_password_and_unknown() {
        let missing = ErrorFacts {
            top: "invalid configuration".into(),
            causes: vec!["password missing".into()],
            ..Default::default()
        };
        assert_eq!(classify(&missing, Phase::Connect, EP).kind, ErrorKind::Auth);
        let odd = ErrorFacts { top: "unexpected message from server".into(), ..Default::default() };
        assert_eq!(classify(&odd, Phase::Query, EP).kind, ErrorKind::Internal);
    }

    #[test]
    fn sentences() {
        assert_eq!(sentence("database \"x\" does not exist"), "Database \"x\" does not exist.");
        assert_eq!(sentence("Done."), "Done.");
    }
}
