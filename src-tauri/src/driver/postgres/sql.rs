//! A small PostgreSQL lexer and the statement classification built on it:
//! the read-only guard, cursor eligibility, transaction tracking and command
//! tags. It understands comments (nested `/* */`), standard and `E''` strings,
//! dollar quotes and quoted identifiers, so keywords inside them don't count.

use crate::model::TransactionStatus;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TokKind {
    Word,
    QuotedIdent,
    Str,
    Number,
    LParen,
    RParen,
    Semicolon,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Token {
    pub kind: TokKind,
    pub start: usize,
    pub end: usize,
}

fn is_word_start(c: u8) -> bool {
    c.is_ascii_alphabetic() || c == b'_' || c >= 0x80
}

fn is_word_char(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'_' || c == b'$' || c >= 0x80
}

/// Index just past the closing quote of a string starting at `quote`.
fn string_end(b: &[u8], quote: usize, backslash_escapes: bool) -> usize {
    let mut j = quote + 1;
    while j < b.len() {
        match b[j] {
            b'\\' if backslash_escapes => j += 2,
            b'\'' if b.get(j + 1) == Some(&b'\'') => j += 2,
            b'\'' => return j + 1,
            _ => j += 1,
        }
    }
    b.len()
}

/// Splits SQL into tokens, skipping whitespace and comments.
pub fn tokenize(sql: &str) -> Vec<Token> {
    let b = sql.as_bytes();
    let n = b.len();
    let mut tokens = Vec::new();
    let mut i = 0;
    let mut push = |kind, start, end: usize| tokens.push(Token { kind, start, end: end.min(n) });
    while i < n {
        let c = b[i];
        let next = b.get(i + 1).copied();
        if c.is_ascii_whitespace() {
            i += 1;
        } else if c == b'-' && next == Some(b'-') {
            while i < n && b[i] != b'\n' {
                i += 1;
            }
        } else if c == b'/' && next == Some(b'*') {
            let mut depth = 1;
            i += 2;
            while i < n && depth > 0 {
                if b[i] == b'/' && b.get(i + 1) == Some(&b'*') {
                    depth += 1;
                    i += 2;
                } else if b[i] == b'*' && b.get(i + 1) == Some(&b'/') {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
        } else if c == b'\'' {
            let end = string_end(b, i, false);
            push(TokKind::Str, i, end);
            i = end;
        } else if c == b'"' {
            let mut j = i + 1;
            while j < n {
                if b[j] == b'"' {
                    if b.get(j + 1) == Some(&b'"') {
                        j += 2;
                        continue;
                    }
                    j += 1;
                    break;
                }
                j += 1;
            }
            push(TokKind::QuotedIdent, i, j);
            i = j.max(i + 1);
        } else if c == b'$' {
            if next.is_some_and(|d| d.is_ascii_digit()) {
                let mut j = i + 1;
                while j < n && b[j].is_ascii_digit() {
                    j += 1;
                }
                push(TokKind::Other, i, j);
                i = j;
                continue;
            }
            let mut j = i + 1;
            while j < n && (b[j].is_ascii_alphanumeric() || b[j] == b'_' || b[j] >= 0x80) {
                j += 1;
            }
            if j < n && b[j] == b'$' {
                let tag = &sql[i..=j];
                let body = j + 1;
                let end = sql[body..].find(tag).map(|p| body + p + tag.len()).unwrap_or(n);
                push(TokKind::Str, i, end);
                i = end;
            } else {
                push(TokKind::Other, i, i + 1);
                i += 1;
            }
        } else if is_word_start(c) {
            let mut j = i;
            while j < n && is_word_char(b[j]) {
                j += 1;
            }
            if j == i + 1 && (c == b'e' || c == b'E') && b.get(j) == Some(&b'\'') {
                let end = string_end(b, j, true);
                push(TokKind::Str, i, end);
                i = end;
            } else {
                push(TokKind::Word, i, j);
                i = j;
            }
        } else if c.is_ascii_digit() || (c == b'.' && next.is_some_and(|d| d.is_ascii_digit())) {
            let mut j = i;
            while j < n && (b[j].is_ascii_alphanumeric() || b[j] == b'.' || b[j] == b'_') {
                j += 1;
            }
            push(TokKind::Number, i, j);
            i = j;
        } else {
            let kind = match c {
                b'(' => TokKind::LParen,
                b')' => TokKind::RParen,
                b';' => TokKind::Semicolon,
                _ => TokKind::Other,
            };
            // Multi-byte characters are word characters, so this is always one ASCII byte.
            push(kind, i, i + 1);
            i += 1;
        }
    }
    tokens
}

/// The statements of a batch (split at top-level `;`, empty ones dropped),
/// each from its first to its last token.
pub fn split_statements(sql: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut first: Option<usize> = None;
    let mut last = 0;
    for t in tokenize(sql) {
        if t.kind == TokKind::Semicolon {
            if let Some(start) = first.take() {
                out.push(&sql[start..last]);
            }
        } else {
            first.get_or_insert(t.start);
            last = t.end;
        }
    }
    if let Some(start) = first {
        out.push(&sql[start..last]);
    }
    out
}

/// The statement without trailing semicolons, whitespace and comments, so it
/// can be embedded in `DECLARE … FOR <sql>` or `COPY (<sql>) TO …`.
pub fn trim_trailing(sql: &str) -> &str {
    let end = tokenize(sql)
        .iter()
        .rev()
        .find(|t| t.kind != TokKind::Semicolon)
        .map(|t| t.end)
        .unwrap_or(0);
    &sql[..end]
}

/// A lowercased word with its paren depth relative to the statement start.
#[derive(Debug, Clone)]
struct Word {
    text: String,
    depth: i32,
}

fn words(sql: &str) -> Vec<Word> {
    let mut depth = 0;
    let mut leading = true;
    let mut out = Vec::new();
    for t in tokenize(sql) {
        match t.kind {
            TokKind::LParen => {
                // Parens before the first word wrap the statement; don't count them.
                if !leading {
                    depth += 1;
                }
            }
            TokKind::RParen => depth -= 1,
            TokKind::Word => {
                leading = false;
                out.push(Word { text: sql[t.start..t.end].to_ascii_lowercase(), depth });
            }
            _ => leading = false,
        }
    }
    out
}

/// What a statement does to the transaction state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TxEffect {
    None,
    /// BEGIN, START TRANSACTION, COMMIT/ROLLBACK AND CHAIN.
    Begin,
    /// COMMIT, END, ROLLBACK, ABORT, PREPARE TRANSACTION.
    End,
    /// ROLLBACK TO [SAVEPOINT].
    RollbackTo,
}

/// The classification of one statement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatementInfo {
    /// The first keyword, lowercased ("" when there is none).
    pub keyword: String,
    /// For `WITH`, the keyword of the main statement; otherwise `keyword`.
    pub main_keyword: String,
    pub tx: TxEffect,
    /// A row-returning query that can run through a cursor.
    pub cursor_eligible: bool,
    /// `WITH` containing INSERT/UPDATE/DELETE/MERGE.
    pub modifying_cte: bool,
}

const MAIN_KEYWORDS: [&str; 7] = ["select", "insert", "update", "delete", "merge", "values", "table"];

pub fn analyze(sql: &str) -> StatementInfo {
    let w = words(sql);
    let at = |i: usize| w.get(i).map(|x| x.text.as_str()).unwrap_or("");
    let keyword = at(0).to_owned();
    let mut main_keyword = keyword.clone();
    let mut modifying_cte = false;
    if keyword == "with" {
        main_keyword = w
            .iter()
            .skip(1)
            .find(|x| x.depth == 0 && MAIN_KEYWORDS.contains(&x.text.as_str()))
            .map(|x| x.text.clone())
            .unwrap_or_default();
        modifying_cte = w.iter().enumerate().any(|(i, x)| match x.text.as_str() {
            "insert" | "delete" | "merge" => true,
            // `FOR UPDATE` / `FOR NO KEY UPDATE` are row locks, not writes.
            "update" => !matches!(i.checked_sub(1).map(|p| w[p].text.as_str()), Some("for" | "key")),
            _ => false,
        });
    }
    let ends_with_chain = |w: &[Word]| {
        let n = w.len();
        n >= 2 && w[n - 1].text == "chain" && w[n - 2].text == "and"
    };
    let tx = match keyword.as_str() {
        "begin" => TxEffect::Begin,
        "start" if at(1) == "transaction" => TxEffect::Begin,
        "commit" | "end" if at(1) == "prepared" => TxEffect::None,
        "commit" | "end" if ends_with_chain(&w) => TxEffect::Begin,
        "commit" | "end" => TxEffect::End,
        "rollback" | "abort" if at(1) == "prepared" => TxEffect::None,
        "rollback" | "abort"
            if at(1) == "to" || (matches!(at(1), "work" | "transaction") && at(2) == "to") =>
        {
            TxEffect::RollbackTo
        }
        "rollback" | "abort" if ends_with_chain(&w) => TxEffect::Begin,
        "rollback" | "abort" => TxEffect::End,
        "prepare" if at(1) == "transaction" => TxEffect::End,
        _ => TxEffect::None,
    };
    let cursor_eligible = match keyword.as_str() {
        "select" | "values" | "table" => !w.iter().any(|x| x.depth == 0 && x.text == "into"),
        "with" => main_keyword == "select" || main_keyword == "values" || main_keyword == "table",
        _ => false,
    } && !modifying_cte;
    StatementInfo { keyword, main_keyword, tx, cursor_eligible, modifying_cte }
}

impl StatementInfo {
    /// BEGIN/COMMIT/ROLLBACK/SAVEPOINT/RELEASE and friends.
    pub fn is_transaction_control(&self) -> bool {
        self.tx != TxEffect::None
            || matches!(self.keyword.as_str(), "savepoint" | "release" | "begin" | "start" | "commit" | "end" | "rollback" | "abort")
    }
}

/// The transaction state after a statement with `effect` ran on a connection
/// that was in `prev`, successfully or not.
pub fn next_status(prev: TransactionStatus, effect: TxEffect, ok: bool) -> TransactionStatus {
    use TransactionStatus::*;
    if ok {
        match effect {
            TxEffect::Begin | TxEffect::RollbackTo => InTransaction,
            TxEffect::End => Idle,
            TxEffect::None => prev,
        }
    } else {
        match (effect, prev) {
            // A failing COMMIT/ROLLBACK still ends the transaction.
            (TxEffect::End, _) => Idle,
            (_, Idle) => Idle,
            _ => Failed,
        }
    }
}

/// The state after a multi-statement batch. On error we can't tell which
/// statement failed; inside (or opening) an explicit transaction we assume it aborted.
pub fn next_status_batch(prev: TransactionStatus, effects: &[TxEffect], ok: bool) -> TransactionStatus {
    if ok {
        effects.iter().fold(prev, |s, e| next_status(s, *e, true))
    } else if prev != TransactionStatus::Idle || effects.contains(&TxEffect::Begin) {
        TransactionStatus::Failed
    } else {
        TransactionStatus::Idle
    }
}

/// Why a read-only session refuses a statement.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadOnlyViolation {
    /// The statement writes or changes the schema (the keyword, uppercased).
    Writes(String),
    /// The statement tries to turn read-only mode off.
    LiftsReadOnly,
}

const WRITE_KEYWORDS: [&str; 19] = [
    "insert", "update", "delete", "merge", "create", "alter", "drop", "truncate", "grant",
    "revoke", "comment", "reindex", "vacuum", "cluster", "refresh", "lock", "call", "do", "import",
];

const LIFT_PHRASES: [&str; 11] = [
    "read write",
    "default_transaction_read_only",
    "transaction_read_only",
    "session characteristics",
    "reset all",
    "set role",
    "set local role",
    "set session role",
    "set session authorization",
    "set local session authorization",
    "set session session authorization",
];

/// The keyword that decides what an `EXPLAIN [ANALYZE] …` statement does.
fn explained_statement(sql: &str) -> &str {
    let tokens = tokenize(sql);
    let mut i = 1;
    if tokens.get(i).map(|t| t.kind) == Some(TokKind::LParen) {
        let mut depth = 0;
        while let Some(t) = tokens.get(i) {
            match t.kind {
                TokKind::LParen => depth += 1,
                TokKind::RParen => {
                    depth -= 1;
                    if depth == 0 {
                        i += 1;
                        break;
                    }
                }
                _ => {}
            }
            i += 1;
        }
    } else {
        while let Some(t) = tokens.get(i) {
            let text = sql[t.start..t.end].to_ascii_lowercase();
            if t.kind == TokKind::Word && matches!(text.as_str(), "analyze" | "analyse" | "verbose") {
                i += 1;
            } else {
                break;
            }
        }
    }
    tokens.get(i).map(|t| &sql[t.start..]).unwrap_or("")
}

/// Whether a statement must not run on a read-only session. Checks every
/// statement of a batch, and the whole text for attempts to lift read-only.
pub fn read_only_violation(sql: &str) -> Option<ReadOnlyViolation> {
    let normalized = tokenize(sql)
        .iter()
        .map(|t| sql[t.start..t.end].to_lowercase())
        .collect::<Vec<_>>()
        .join(" ");
    let collapsed = normalized.split_whitespace().collect::<Vec<_>>().join(" ");
    if LIFT_PHRASES.iter().any(|p| collapsed.contains(p)) {
        return Some(ReadOnlyViolation::LiftsReadOnly);
    }
    for statement in split_statements(sql) {
        let mut statement = statement;
        let mut info = analyze(statement);
        while info.keyword == "explain" {
            statement = explained_statement(statement);
            info = analyze(statement);
        }
        let w = words(statement);
        let kw = info.keyword.as_str();
        if WRITE_KEYWORDS.contains(&kw) {
            return Some(ReadOnlyViolation::Writes(kw.to_ascii_uppercase()));
        }
        if kw == "security" && w.get(1).is_some_and(|x| x.text == "label") {
            return Some(ReadOnlyViolation::Writes("SECURITY LABEL".into()));
        }
        if kw == "copy" && w.iter().any(|x| x.depth == 0 && x.text == "from") {
            return Some(ReadOnlyViolation::Writes("COPY … FROM".into()));
        }
        if kw == "with" && (info.modifying_cte || matches!(info.main_keyword.as_str(), "insert" | "update" | "delete" | "merge")) {
            return Some(ReadOnlyViolation::Writes(if info.modifying_cte {
                "WITH … (data-modifying)".into()
            } else {
                info.main_keyword.to_ascii_uppercase()
            }));
        }
    }
    None
}

/// `COPY … FROM STDIN` / `TO STDOUT` need the copy sub-protocol, which runs
/// through export instead.
pub fn uses_copy_stream(sql: &str) -> bool {
    split_statements(sql).iter().any(|s| {
        let w = words(s);
        w.first().is_some_and(|x| x.text == "copy")
            && w.iter().any(|x| x.depth == 0 && (x.text == "stdin" || x.text == "stdout"))
    })
}

/// Two- and three-word object types of CREATE/ALTER/DROP.
fn object_type(w: &[Word]) -> String {
    const MODIFIERS: [&str; 13] = [
        "or", "replace", "unique", "temp", "temporary", "unlogged", "global", "local", "trusted",
        "procedural", "default", "constraint", "recursive",
    ];
    let rest: Vec<&str> = w.iter().skip(1).map(|x| x.text.as_str()).collect();
    let mut i = 0;
    // `ALTER DEFAULT PRIVILEGES` keeps its DEFAULT.
    if !(rest.first() == Some(&"default") && rest.get(1) == Some(&"privileges")) {
        while rest.get(i).is_some_and(|x| MODIFIERS.contains(x)) {
            i += 1;
        }
    }
    let a = rest.get(i).copied().unwrap_or("");
    let b = rest.get(i + 1).copied().unwrap_or("");
    let c = rest.get(i + 2).copied().unwrap_or("");
    let words: Vec<&str> = match (a, b) {
        ("foreign", "data") => vec![a, b, c],
        ("text", "search") => vec![a, b, c],
        ("materialized", "view")
        | ("foreign", "table")
        | ("event", "trigger")
        | ("user", "mapping")
        | ("access", "method")
        | ("operator", "class")
        | ("operator", "family")
        | ("default", "privileges")
        | ("large", "object") => vec![a, b],
        _ => vec![a],
    };
    words.join(" ").to_ascii_uppercase()
}

/// The command tag the server would send for `sql` and `rows` (tokio-postgres
/// exposes only the row count, so the words come from the statement), plus the
/// affected row count for DML.
pub fn command_tag(sql: &str, rows: u64) -> (String, Option<u64>) {
    let mut info = analyze(sql);
    let w = words(sql);
    let at = |i: usize| w.get(i).map(|x| x.text.as_str()).unwrap_or("");
    if info.keyword == "with" {
        info.keyword = info.main_keyword.clone();
    }
    let dml = |tag: String| (tag, Some(rows));
    let plain = |tag: &str| (tag.to_owned(), None);
    match info.keyword.as_str() {
        "select" | "values" | "table" => (format!("SELECT {rows}"), None),
        "insert" => dml(format!("INSERT 0 {rows}")),
        "update" => dml(format!("UPDATE {rows}")),
        "delete" => dml(format!("DELETE {rows}")),
        "merge" => dml(format!("MERGE {rows}")),
        "copy" => (format!("COPY {rows}"), None),
        "fetch" => (format!("FETCH {rows}"), None),
        "move" => (format!("MOVE {rows}"), None),
        "begin" => plain("BEGIN"),
        "start" => plain("START TRANSACTION"),
        "commit" | "end" if at(1) == "prepared" => plain("COMMIT PREPARED"),
        "commit" | "end" => plain("COMMIT"),
        "rollback" | "abort" if at(1) == "prepared" => plain("ROLLBACK PREPARED"),
        "rollback" | "abort" => plain("ROLLBACK"),
        "prepare" if at(1) == "transaction" => plain("PREPARE TRANSACTION"),
        "declare" => plain("DECLARE CURSOR"),
        "close" if at(1) == "all" => plain("CLOSE CURSOR ALL"),
        "close" => plain("CLOSE CURSOR"),
        "deallocate" if at(1) == "all" || at(2) == "all" => plain("DEALLOCATE ALL"),
        "discard" => (format!("DISCARD {}", at(1).to_ascii_uppercase()), None),
        "analyse" => plain("ANALYZE"),
        "truncate" => plain("TRUNCATE TABLE"),
        "lock" => plain("LOCK TABLE"),
        "refresh" => plain("REFRESH MATERIALIZED VIEW"),
        "security" => plain("SECURITY LABEL"),
        "import" => plain("IMPORT FOREIGN SCHEMA"),
        "reassign" => plain("REASSIGN OWNED"),
        "create"
            if matches!(object_type(&w).as_str(), "TABLE" | "MATERIALIZED VIEW")
                && w.iter().any(|x| x.depth == 0 && x.text == "as") =>
        {
            (format!("SELECT {rows}"), None)
        }
        "create" | "alter" | "drop" => {
            (format!("{} {}", info.keyword.to_ascii_uppercase(), object_type(&w)), None)
        }
        "" => plain("EMPTY"),
        other => (other.to_ascii_uppercase(), None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use TransactionStatus::*;

    fn kw(sql: &str) -> String {
        analyze(sql).keyword
    }

    #[test]
    fn lexer_skips_comments_strings_and_dollar_quotes() {
        assert_eq!(kw("  -- hi\n /* a /* nested */ b */ (SELECT 1)"), "select");
        let toks = tokenize("SELECT 'it''s; DROP', E'\\'x;', $f$ ; DELETE $f$, \"a\"\"b\", $1");
        let kinds: Vec<TokKind> = toks.iter().map(|t| t.kind).collect();
        assert!(!kinds.contains(&TokKind::Semicolon));
        assert_eq!(kinds.iter().filter(|k| **k == TokKind::Str).count(), 3);
        assert_eq!(split_statements("SELECT ';'; ;; SELECT $$;$$ -- x;\n"), vec!["SELECT ';'", "SELECT $$;$$"]);
        assert_eq!(trim_trailing("SELECT 1 ; -- trailing\n /* c */ ;"), "SELECT 1");
        assert_eq!(trim_trailing("SELECT 'a;' -- c"), "SELECT 'a;'");
        assert!(split_statements("  -- only a comment\n").is_empty());
    }

    #[test]
    fn cursor_eligibility() {
        for sql in [
            "SELECT * FROM t",
            "  (select 1)",
            "/* x */ WITH a AS (SELECT 1) SELECT * FROM a",
            "WITH RECURSIVE t(n) AS (VALUES (1) UNION ALL SELECT n+1 FROM t) SELECT * FROM t",
            "VALUES (1), (2)",
            "TABLE t",
            "SELECT * FROM t FOR UPDATE",
            "WITH a AS (SELECT 1) SELECT * FROM a FOR NO KEY UPDATE",
        ] {
            assert!(analyze(sql).cursor_eligible, "{sql}");
        }
        for sql in [
            "INSERT INTO t VALUES (1)",
            "WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d",
            "WITH a AS (SELECT 1) INSERT INTO t SELECT * FROM a",
            "SELECT * INTO t2 FROM t",
            "EXPLAIN SELECT 1",
            "SHOW search_path",
            "",
        ] {
            assert!(!analyze(sql).cursor_eligible, "{sql}");
        }
    }

    #[test]
    fn transaction_effects() {
        let fx = |sql: &str| analyze(sql).tx;
        assert_eq!(fx("BEGIN"), TxEffect::Begin);
        assert_eq!(fx("begin isolation level serializable"), TxEffect::Begin);
        assert_eq!(fx("START TRANSACTION READ ONLY"), TxEffect::Begin);
        assert_eq!(fx("COMMIT"), TxEffect::End);
        assert_eq!(fx("end work"), TxEffect::End);
        assert_eq!(fx("ROLLBACK"), TxEffect::End);
        assert_eq!(fx("abort"), TxEffect::End);
        assert_eq!(fx("PREPARE TRANSACTION 'x'"), TxEffect::End);
        assert_eq!(fx("ROLLBACK TO SAVEPOINT a"), TxEffect::RollbackTo);
        assert_eq!(fx("rollback work to a"), TxEffect::RollbackTo);
        assert_eq!(fx("COMMIT AND CHAIN"), TxEffect::Begin);
        assert_eq!(fx("COMMIT AND NO CHAIN"), TxEffect::End);
        assert_eq!(fx("COMMIT PREPARED 'x'"), TxEffect::None);
        assert_eq!(fx("SAVEPOINT a"), TxEffect::None);
        assert_eq!(fx("PREPARE p AS SELECT 1"), TxEffect::None);
        assert_eq!(fx("SELECT 'BEGIN'"), TxEffect::None);
        assert!(analyze("savepoint a").is_transaction_control());
        assert!(!analyze("select 1").is_transaction_control());
    }

    #[test]
    fn transaction_status_tracking() {
        assert_eq!(next_status(Idle, TxEffect::Begin, true), InTransaction);
        assert_eq!(next_status(InTransaction, TxEffect::None, true), InTransaction);
        assert_eq!(next_status(InTransaction, TxEffect::None, false), Failed);
        assert_eq!(next_status(Failed, TxEffect::None, false), Failed);
        assert_eq!(next_status(Failed, TxEffect::RollbackTo, true), InTransaction);
        assert_eq!(next_status(Failed, TxEffect::RollbackTo, false), Failed);
        assert_eq!(next_status(Failed, TxEffect::End, true), Idle);
        assert_eq!(next_status(InTransaction, TxEffect::End, false), Idle);
        assert_eq!(next_status(Idle, TxEffect::None, false), Idle);
        assert_eq!(next_status_batch(Idle, &[TxEffect::Begin, TxEffect::None], true), InTransaction);
        assert_eq!(next_status_batch(Idle, &[TxEffect::Begin, TxEffect::None, TxEffect::End], true), Idle);
        assert_eq!(next_status_batch(Idle, &[TxEffect::Begin, TxEffect::None], false), Failed);
        assert_eq!(next_status_batch(Idle, &[TxEffect::None, TxEffect::None], false), Idle);
    }

    #[test]
    fn read_only_guard() {
        use ReadOnlyViolation::*;
        let v = read_only_violation;
        assert_eq!(v("insert into t values (1)"), Some(Writes("INSERT".into())));
        assert_eq!(v("  /* c */ (UPDATE t SET a = 1)"), Some(Writes("UPDATE".into())));
        assert_eq!(v("select 1; delete from t"), Some(Writes("DELETE".into())));
        assert_eq!(v("DROP TABLE t"), Some(Writes("DROP".into())));
        assert_eq!(v("do $$ begin perform 1; end $$"), Some(Writes("DO".into())));
        assert_eq!(v("security label on table t is 'x'"), Some(Writes("SECURITY LABEL".into())));
        assert_eq!(v("COPY t FROM '/tmp/x.csv'"), Some(Writes("COPY … FROM".into())));
        assert_eq!(v("COPY (SELECT * FROM t) TO STDOUT"), None);
        assert_eq!(v("EXPLAIN ANALYZE DELETE FROM t"), Some(Writes("DELETE".into())));
        assert_eq!(v("EXPLAIN (ANALYZE, BUFFERS) INSERT INTO t VALUES (1)"), Some(Writes("INSERT".into())));
        assert_eq!(v("EXPLAIN SELECT 1"), None);
        assert!(matches!(v("WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d"), Some(Writes(_))));
        assert_eq!(v("SET default_transaction_read_only = off"), Some(LiftsReadOnly));
        assert_eq!(v("set   transaction read\n write"), Some(LiftsReadOnly));
        assert_eq!(v("BEGIN READ WRITE"), Some(LiftsReadOnly));
        assert_eq!(v("SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE"), Some(LiftsReadOnly));
        assert_eq!(v("RESET ALL"), Some(LiftsReadOnly));
        assert_eq!(v("SET ROLE admin"), Some(LiftsReadOnly));
        assert_eq!(v("set session authorization bob"), Some(LiftsReadOnly));
        assert_eq!(v("SELECT set_config('default_transaction_read_only', 'off', false)"), Some(LiftsReadOnly));
        assert_eq!(v("SELECT * FROM t WHERE note = 'insert'"), None);
        assert_eq!(v("SELECT 1 -- DELETE FROM t"), None);
        assert_eq!(v("SHOW search_path"), None);
        assert_eq!(v("BEGIN; SELECT 1; COMMIT"), None);
        assert_eq!(v("SELECT * FROM t FOR UPDATE"), None);
    }

    #[test]
    fn copy_streams() {
        assert!(uses_copy_stream("COPY t TO STDOUT"));
        assert!(uses_copy_stream("copy t from stdin with (format csv)"));
        assert!(!uses_copy_stream("COPY t TO '/tmp/out.csv'"));
        assert!(!uses_copy_stream("SELECT 'stdin'"));
    }

    #[test]
    fn command_tags() {
        assert_eq!(command_tag("select * from t", 20), ("SELECT 20".into(), None));
        assert_eq!(command_tag("UPDATE t SET a = 1", 3), ("UPDATE 3".into(), Some(3)));
        assert_eq!(command_tag("insert into t values (1)", 1), ("INSERT 0 1".into(), Some(1)));
        assert_eq!(command_tag("DELETE FROM t", 0), ("DELETE 0".into(), Some(0)));
        assert_eq!(
            command_tag("WITH a AS (SELECT 1) UPDATE t SET x = 1 FROM a", 2),
            ("UPDATE 2".into(), Some(2))
        );
        assert_eq!(command_tag("CREATE TABLE t (id int)", 0).0, "CREATE TABLE");
        assert_eq!(command_tag("create or replace view v as select 1", 0).0, "CREATE VIEW");
        assert_eq!(command_tag("CREATE UNIQUE INDEX i ON t (a)", 0).0, "CREATE INDEX");
        assert_eq!(command_tag("create temp table t as select 1", 1).0, "SELECT 1");
        assert_eq!(command_tag("CREATE MATERIALIZED VIEW m AS SELECT 1", 1).0, "SELECT 1");
        assert_eq!(command_tag("DROP MATERIALIZED VIEW m", 0).0, "DROP MATERIALIZED VIEW");
        assert_eq!(command_tag("alter foreign data wrapper w owner to x", 0).0, "ALTER FOREIGN DATA WRAPPER");
        assert_eq!(command_tag("ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO x", 0).0, "ALTER DEFAULT PRIVILEGES");
        assert_eq!(command_tag("begin", 0).0, "BEGIN");
        assert_eq!(command_tag("end", 0).0, "COMMIT");
        assert_eq!(command_tag("truncate t", 0).0, "TRUNCATE TABLE");
        assert_eq!(command_tag("set search_path = x", 0).0, "SET");
        assert_eq!(command_tag("explain analyze select 1", 3).0, "EXPLAIN");
        assert_eq!(command_tag("discard all", 0).0, "DISCARD ALL");
    }
}
