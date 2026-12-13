use datadan_core::error::{AppError, ErrorKind};
use serde_json::json;

pub struct Failure(pub u8, pub &'static str, pub &'static str, pub Option<String>);
pub const USAGE: Failure = Failure(2, "usage", "Invalid arguments or SQL input. See datadan --help.", None);
pub const LIMIT: Failure = Failure(
    2,
    "output_limit",
    "Result metadata or the first row exceeds the output limit.",
    None,
);
pub const IO: Failure = Failure(1, "io", "Could not read input or write output.", None);

impl From<AppError> for Failure {
    fn from(e: AppError) -> Self {
        use ErrorKind::*;
        let (exit, code, message) = match e.kind {
            ReadOnly => (
                3,
                "access",
                "Access denied. Check the target and CLI permission in Desktop. Only one read-only query is allowed.",
            ),
            InvalidInput if e.message == "Row exceeds output limit." => return LIMIT,
            InvalidInput if e.message.starts_with("Ambiguous") => {
                (2, "ambiguous", "Ambiguous target. Specify project and connection IDs.")
            }
            InvalidInput => return USAGE,
            SecretStore => (
                4,
                "keychain",
                "Unlock the OS keychain and allow DataDan to read the saved password.",
            ),
            Storage => (
                1,
                "configuration",
                "Cannot read configuration. Open Desktop to check or upgrade the saved profiles.",
            ),
            Timeout => (6, "timeout", "The operation exceeded its deadline."),
            Cancelled => (130, "cancelled", "The operation was cancelled."),
            Query => (5, "sql", "The database rejected the statement or object lookup."),
            Internal => (1, "internal", "DataDan could not complete the operation."),
            _ => (
                4,
                "connection",
                "Cannot connect. Check the saved connection and network in Desktop.",
            ),
        };
        Self(
            exit,
            code,
            message,
            e.code
                .filter(|s| s.len() == 5 && s.bytes().all(|c| c.is_ascii_uppercase() || c.is_ascii_digit())),
        )
    }
}

impl Failure {
    pub fn diagnostic(&self, json: bool) -> String {
        if json {
            json!({"version":1,"error":{"code":self.1,"message":self.2,"sqlstate":self.3}}).to_string()
        } else {
            format!(
                "datadan: {}{}",
                self.2,
                self.3.as_ref().map(|s| format!(" (SQLSTATE {s})")).unwrap_or_default()
            )
        }
    }
}
