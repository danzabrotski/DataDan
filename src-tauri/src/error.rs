//! The error every command returns. Mirrors `AppErrorWire` in `src/domain/Errors.ts`.
//!
//! An `AppError` is built from server error fields, IO error kinds and fixed
//! sentences. It never carries a password or a connection string, so it is safe
//! to serialise to the webview and to log its `kind`.

use serde::Serialize;

/// What went wrong, in terms the UI can act on. Serialised in camelCase
/// (`"tlsRequired"`, `"databaseNotFound"`, ...), exactly the `ErrorKind` literals.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ErrorKind {
    Auth,
    Unreachable,
    Timeout,
    Tls,
    TlsRequired,
    DatabaseNotFound,
    Query,
    Cancelled,
    ReadOnly,
    NotConnected,
    ConnectionLost,
    SecretStore,
    Storage,
    InvalidInput,
    Internal,
}

/// `{ kind, message, detail, hint, code, position, statementIndex }`; absent
/// fields serialise as `null`.
#[derive(Debug, Clone, PartialEq, Serialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
#[error("{kind:?}: {message}")]
pub struct AppError {
    pub kind: ErrorKind,
    pub message: String,
    pub detail: Option<String>,
    pub hint: Option<String>,
    /// SQLSTATE for server errors.
    pub code: Option<String>,
    /// 1-based character position in the statement.
    pub position: Option<u32>,
    /// Which statement of a batch failed (edits).
    pub statement_index: Option<u32>,
}

impl AppError {
    pub fn new(kind: ErrorKind, message: impl Into<String>) -> Self {
        AppError {
            kind,
            message: message.into(),
            detail: None,
            hint: None,
            code: None,
            position: None,
            statement_index: None,
        }
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    pub fn with_hint(mut self, hint: impl Into<String>) -> Self {
        self.hint = Some(hint.into());
        self
    }

    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }

    pub fn with_statement_index(mut self, index: usize) -> Self {
        self.statement_index = Some(u32::try_from(index).unwrap_or(u32::MAX));
        self
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::InvalidInput, message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Internal, message)
    }

    pub fn storage(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::Storage, message)
    }

    pub fn read_only(message: impl Into<String>) -> Self {
        Self::new(ErrorKind::ReadOnly, message)
    }

    pub fn cancelled() -> Self {
        Self::new(ErrorKind::Cancelled, "The query was cancelled.")
    }

    pub fn timed_out() -> Self {
        Self::new(
            ErrorKind::Timeout,
            "The query took longer than its time limit and was cancelled.",
        )
    }

    pub fn not_connected() -> Self {
        Self::new(
            ErrorKind::NotConnected,
            "This session is closed or was never opened.",
        )
        .with_hint("Reconnect and try again.")
    }
}

pub type AppResult<T> = Result<T, AppError>;

/// Joins a background task, turning a panic or cancellation into an `internal` error.
pub(crate) fn join_error(err: tokio::task::JoinError) -> AppError {
    AppError::internal(format!("A background task failed: {err}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serialises_every_field_with_nulls() {
        let err = AppError::new(ErrorKind::TlsRequired, "SSL required").with_statement_index(2);
        let json = serde_json::to_value(&err).unwrap();
        assert_eq!(
            json,
            serde_json::json!({
                "kind": "tlsRequired",
                "message": "SSL required",
                "detail": null,
                "hint": null,
                "code": null,
                "position": null,
                "statementIndex": 2
            })
        );
    }

    #[test]
    fn kinds_use_the_wire_literals() {
        let names: Vec<String> = [
            ErrorKind::Auth,
            ErrorKind::Unreachable,
            ErrorKind::Timeout,
            ErrorKind::Tls,
            ErrorKind::TlsRequired,
            ErrorKind::DatabaseNotFound,
            ErrorKind::Query,
            ErrorKind::Cancelled,
            ErrorKind::ReadOnly,
            ErrorKind::NotConnected,
            ErrorKind::ConnectionLost,
            ErrorKind::SecretStore,
            ErrorKind::Storage,
            ErrorKind::InvalidInput,
            ErrorKind::Internal,
        ]
        .iter()
        .map(|k| serde_json::to_value(k).unwrap().as_str().unwrap().to_owned())
        .collect();
        assert_eq!(
            names,
            [
                "auth",
                "unreachable",
                "timeout",
                "tls",
                "tlsRequired",
                "databaseNotFound",
                "query",
                "cancelled",
                "readOnly",
                "notConnected",
                "connectionLost",
                "secretStore",
                "storage",
                "invalidInput",
                "internal"
            ]
        );
    }
}
