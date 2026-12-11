//! Per-connection query history in `<app_data_dir>/history/<connectionId>.jsonl`.
//!
//! One JSON object per line, oldest first on disk, newest first from
//! [`HistoryStore::list`]. Capped at [`HISTORY_CAP`] entries per connection.
//! Password literals are redacted before anything is written.

use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{BufRead, BufReader, ErrorKind as IoErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{LazyLock, Mutex};

use regex::{Captures, Regex};

use crate::error::AppError;
use crate::fsutil::{atomic_write, io_error, safe_file_stem};
use crate::model::HistoryEntry;

pub const HISTORY_CAP: usize = 2000;
/// The file may grow this far past the cap before it is compacted.
const COMPACT_SLACK: usize = HISTORY_CAP / 10;

const REDACTED: &str = "<redacted>";

/// `PASSWORD E'…'` (backslash escapes).
static PASSWORD_E_LITERAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(password\s+)E'(?:[^'\\]|''|\\.)*'").unwrap());
/// `PASSWORD '…'`.
static PASSWORD_LITERAL: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)\b(password\s+)'(?:[^']|'')*'").unwrap());
/// `PASSWORD $$…$$`.
static PASSWORD_DOLLAR: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)\b(password\s+)\$\$.*?\$\$").unwrap());
/// An unterminated `PASSWORD '…` running to the end of the text.
static PASSWORD_UNTERMINATED: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?is)\b(password\s+)E?'(?:[^']|'')*$").unwrap());
/// `password=…` in a conninfo string (inside an SQL literal the quotes are doubled)
/// or `password = '…'` in a comparison.
static PASSWORD_ASSIGNMENT: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(password\s*=\s*)(''(?:[^']|'''')*''|'(?:[^']|'')*'|"[^"]*"|[^\s'";,)]+)"#)
        .unwrap()
});
/// `postgres://user:secret@host` style URIs.
static URI_PASSWORD: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#"(?i)\b(postgres(?:ql)?://[^:/@\s'"]*:)[^@\s'"]*@"#).unwrap()
});

/// Replaces password literals in SQL (or an error message) with `'<redacted>'`.
pub fn redact(text: &str) -> String {
    let quoted = format!("${{1}}'{REDACTED}'");
    let out = PASSWORD_E_LITERAL.replace_all(text, quoted.as_str());
    let out = PASSWORD_LITERAL.replace_all(&out, quoted.as_str());
    let out = PASSWORD_DOLLAR.replace_all(&out, quoted.as_str());
    let out = PASSWORD_UNTERMINATED.replace_all(&out, quoted.as_str());
    let out = PASSWORD_ASSIGNMENT.replace_all(&out, |caps: &Captures| {
        let value = &caps[2];
        let replacement = if value.starts_with("''") {
            format!("''{REDACTED}''")
        } else if value.starts_with('\'') {
            format!("'{REDACTED}'")
        } else if value.starts_with('"') {
            format!("\"{REDACTED}\"")
        } else {
            REDACTED.to_owned()
        };
        format!("{}{}", &caps[1], replacement)
    });
    let out = URI_PASSWORD.replace_all(&out, format!("${{1}}{REDACTED}@").as_str());
    out.into_owned()
}

pub struct HistoryStore {
    dir: PathBuf,
    /// Line counts of files already seen; the mutex also serialises file access.
    counts: Mutex<HashMap<String, usize>>,
}

impl HistoryStore {
    pub fn new(data_dir: &Path) -> Self {
        HistoryStore { dir: data_dir.join("history"), counts: Mutex::new(HashMap::new()) }
    }

    pub fn path(&self, connection_id: &str) -> PathBuf {
        self.dir.join(format!("{}.jsonl", safe_file_stem(connection_id)))
    }

    /// Appends an entry (with its SQL and error redacted).
    pub fn record(&self, mut entry: HistoryEntry) -> Result<(), AppError> {
        entry.sql = redact(&entry.sql);
        entry.error = entry.error.map(|e| redact(&e));
        let mut line = serde_json::to_string(&entry)
            .map_err(|e| AppError::internal(format!("Couldn't encode a history entry: {e}")))?;
        line.push('\n');

        let mut counts = self.counts.lock().unwrap();
        let path = self.path(&entry.connection_id);
        fs::create_dir_all(&self.dir).map_err(|e| io_error("create the folder", &self.dir, &e))?;
        let count = match counts.get(&entry.connection_id) {
            Some(count) => *count,
            None => read_lines(&path)?.len(),
        };
        let mut file = OpenOptions::new()
            .create(true)
            .append(true)
            .open(&path)
            .map_err(|e| io_error("open", &path, &e))?;
        file.write_all(line.as_bytes()).map_err(|e| io_error("write", &path, &e))?;
        drop(file);

        let mut count = count + 1;
        if count > HISTORY_CAP + COMPACT_SLACK {
            let lines = read_lines(&path)?;
            let keep = &lines[lines.len().saturating_sub(HISTORY_CAP)..];
            let mut text = keep.join("\n");
            text.push('\n');
            atomic_write(&path, text.as_bytes())?;
            count = keep.len();
        }
        counts.insert(entry.connection_id.clone(), count);
        Ok(())
    }

    /// Newest first, filtered by a case-insensitive substring of the SQL.
    pub fn list(
        &self,
        connection_id: &str,
        search: Option<&str>,
        limit: usize,
    ) -> Result<Vec<HistoryEntry>, AppError> {
        let _guard = self.counts.lock().unwrap();
        let lines = read_lines(&self.path(connection_id))?;
        let needle = search.map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
        Ok(lines
            .iter()
            .rev()
            .take(HISTORY_CAP)
            .filter_map(|line| serde_json::from_str::<HistoryEntry>(line).ok())
            .filter(|e| needle.as_ref().is_none_or(|n| e.sql.to_lowercase().contains(n)))
            .take(limit)
            .collect())
    }

    pub fn clear(&self, connection_id: &str) -> Result<(), AppError> {
        let mut counts = self.counts.lock().unwrap();
        counts.remove(connection_id);
        let path = self.path(connection_id);
        match fs::remove_file(&path) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == IoErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error("delete", &path, &e)),
        }
    }
}

fn read_lines(path: &Path) -> Result<Vec<String>, AppError> {
    let file = match fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == IoErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(io_error("read", path, &e)),
    };
    let mut lines = Vec::new();
    for line in BufReader::new(file).lines() {
        let line = line.map_err(|e| io_error("read", path, &e))?;
        if !line.trim().is_empty() {
            lines.push(line);
        }
    }
    Ok(lines)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn redacts_password_literals() {
        assert_eq!(
            redact("ALTER ROLE app WITH PASSWORD 'hunter2' VALID UNTIL 'infinity'"),
            "ALTER ROLE app WITH PASSWORD '<redacted>' VALID UNTIL 'infinity'"
        );
        assert_eq!(
            redact("create user x encrypted password 'it''s secret';"),
            "create user x encrypted password '<redacted>';"
        );
        assert_eq!(redact(r"CREATE ROLE x PASSWORD E'a\'b'"), "CREATE ROLE x PASSWORD '<redacted>'");
        assert_eq!(redact("CREATE ROLE x PASSWORD $$pw$$"), "CREATE ROLE x PASSWORD '<redacted>'");
        assert_eq!(redact("CREATE ROLE x PASSWORD 'unterminated"), "CREATE ROLE x PASSWORD '<redacted>'");
        assert_eq!(
            redact("CREATE USER MAPPING FOR me SERVER s OPTIONS (user 'u', password 'p4ss')"),
            "CREATE USER MAPPING FOR me SERVER s OPTIONS (user 'u', password '<redacted>')"
        );
    }

    #[test]
    fn redacts_connection_strings() {
        assert_eq!(
            redact("SELECT dblink_connect('host=db user=u password=s3cr3t dbname=x')"),
            "SELECT dblink_connect('host=db user=u password=<redacted> dbname=x')"
        );
        assert_eq!(
            redact("SELECT dblink_connect('host=db password=''my pass'' dbname=x')"),
            "SELECT dblink_connect('host=db password=''<redacted>'' dbname=x')"
        );
        assert_eq!(
            redact("SELECT dblink('postgresql://app:t0p@db:5432/x', 'select 1')"),
            "SELECT dblink('postgresql://app:<redacted>@db:5432/x', 'select 1')"
        );
        assert_eq!(
            redact("SELECT * FROM users WHERE password = 'abc'"),
            "SELECT * FROM users WHERE password = '<redacted>'"
        );
    }

    #[test]
    fn leaves_ordinary_sql_alone() {
        let sql = "SELECT password_encryption, 'password' FROM t WHERE x = 'PASSWORD'";
        assert_eq!(redact(sql), sql);
        assert_eq!(redact("SHOW password_encryption"), "SHOW password_encryption");
    }

    fn entry(id: &str, sql: &str) -> HistoryEntry {
        HistoryEntry {
            id: id.into(),
            connection_id: "conn".into(),
            database: "db".into(),
            sql: sql.into(),
            executed_at: "2026-01-01T00:00:00.000Z".into(),
            duration_ms: Some(1.0),
            row_count: Some(1),
            error: None,
        }
    }

    #[test]
    fn newest_first_search_and_clear() {
        let dir = tempfile::tempdir().unwrap();
        let store = HistoryStore::new(dir.path());
        store.record(entry("1", "SELECT 1")).unwrap();
        store.record(entry("2", "select * from Orders")).unwrap();
        store.record(entry("3", "ALTER ROLE a PASSWORD 'pw'")).unwrap();
        let all = store.list("conn", None, 10).unwrap();
        assert_eq!(all.iter().map(|e| e.id.as_str()).collect::<Vec<_>>(), ["3", "2", "1"]);
        assert_eq!(all[0].sql, "ALTER ROLE a PASSWORD '<redacted>'");
        let found = store.list("conn", Some("ORDERS"), 10).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(store.list("conn", None, 2).unwrap().len(), 2);
        let raw = fs::read_to_string(store.path("conn")).unwrap();
        assert!(!raw.contains("'pw'"));
        store.clear("conn").unwrap();
        assert!(store.list("conn", None, 10).unwrap().is_empty());
    }

    #[test]
    fn caps_entries_per_connection() {
        let dir = tempfile::tempdir().unwrap();
        let store = HistoryStore::new(dir.path());
        for i in 0..(HISTORY_CAP + COMPACT_SLACK + 5) {
            store.record(entry(&i.to_string(), "SELECT 1")).unwrap();
        }
        let lines = read_lines(&store.path("conn")).unwrap();
        assert!(lines.len() <= HISTORY_CAP + COMPACT_SLACK);
        let listed = store.list("conn", None, usize::MAX).unwrap();
        assert_eq!(listed.len(), HISTORY_CAP);
        assert_eq!(listed[0].id, (HISTORY_CAP + COMPACT_SLACK + 4).to_string());
    }
}
