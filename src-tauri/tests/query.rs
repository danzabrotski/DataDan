//! Query runs (text values, categories, cursors, errors, cancel, timeout,
//! transactions, notices), edits, read-only sessions, history and export.

mod common;

use std::time::{Duration, Instant};

use common::*;
use datadan_lib::error::ErrorKind;
use datadan_lib::model::*;

const FIXTURE: &str = r#"
CREATE TYPE mood AS ENUM ('ok', 'sad');
CREATE TABLE t_types (
    id int PRIMARY KEY, b boolean, i8 int8, f8 float8, n numeric(10,2), t text, u uuid, j jsonb,
    ts timestamptz, d date, arr int4[], tarr text[], by bytea, ip inet, iv interval, m mood, money_v money
);
INSERT INTO t_types VALUES
    (1, true, 9007199254740993, 1.5, 12.50, 'hello', 'a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11', '{"a": [1, 2]}',
     '2026-01-02 03:04:05+00', '2026-01-02', '{1,2,3}', '{"a b",c}', '\xdeadbeef', '10.0.0.1', '1 day 02:00:00', 'ok', 12.34),
    (2, NULL, NULL, 'NaN', NULL, '', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
CREATE TABLE t_big AS SELECT g AS id, md5(g::text) AS hash FROM generate_series(1, 5000) g;
CREATE TABLE t_edit (id int PRIMARY KEY, name text NOT NULL);
INSERT INTO t_edit VALUES (1, 'a'), (2, 'b'), (3, 'c');
CREATE TABLE t_edit2 (id int PRIMARY KEY, name text NOT NULL);
INSERT INTO t_edit2 VALUES (1, 'a'), (2, 'b'), (3, 'c');
CREATE TABLE t_dml (id int PRIMARY KEY, name text);
INSERT INTO t_dml VALUES (1, 'a'), (2, 'b'), (3, 'c');
CREATE TABLE t_cte (id int PRIMARY KEY);
INSERT INTO t_cte VALUES (1), (2);
CREATE TABLE t_tx (id int);
CREATE TABLE t_ro (id int);
CREATE SEQUENCE s_ro;
"#;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn queries() {
    let pg = start(Server::Ssl).await;
    exec(pg.port, FIXTURE).await;
    let port = pg.port;
    run_cases(vec![
        case!(text_values_and_categories, port),
        case!(bounded_read_only, port),
        case!(console_cursor_limits_rows, port),
        case!(pool_runs_truncate, port),
        case!(syntax_error_has_position, port),
        case!(cancel_a_running_query, port),
        case!(timeout_cancels_the_query, port),
        case!(console_transaction_status, port),
        case!(notices_multi_statement_and_dml, port),
        case!(edits_commit_atomically, port),
        case!(edits_roll_back_on_mismatch_or_error, port),
        case!(read_only_sessions_refuse_writes, port),
        case!(history_is_recorded_and_redacted, port),
        case!(export_csv_and_json, port),
        case!(consoles_close_and_reopen, port),
    ])
    .await;
    drop(pg);
}

async fn open(port: u16, id: &str) -> (Ctx, SessionInfo) {
    let c = ctx(port);
    let session = c.session(id, SslMode::Prefer, false).await;
    (c, session)
}

async fn text_values_and_categories(port: u16) {
    let (c, s) = open(port, "types").await;
    let r = c.pool(&s, "SELECT * FROM t_types ORDER BY id").await.unwrap();
    let categories: Vec<(&str, TypeCategory, &str)> =
        r.columns.iter().map(|col| (col.name.as_str(), col.category, col.type_name.as_str())).collect();
    use TypeCategory as C;
    assert_eq!(
        categories,
        vec![
            ("id", C::Integer, "int4"),
            ("b", C::Boolean, "bool"),
            ("i8", C::Integer, "int8"),
            ("f8", C::Float, "float8"),
            ("n", C::Numeric, "numeric"),
            ("t", C::Text, "text"),
            ("u", C::Uuid, "uuid"),
            ("j", C::Json, "jsonb"),
            ("ts", C::Timestamptz, "timestamptz"),
            ("d", C::Date, "date"),
            ("arr", C::Array, "int4[]"),
            ("tarr", C::Array, "text[]"),
            ("by", C::Bytea, "bytea"),
            ("ip", C::Network, "inet"),
            ("iv", C::Interval, "interval"),
            ("m", C::Enum, "mood"),
            ("money_v", C::Money, "money"),
        ]
    );
    assert!(r.columns[0].table_oid.is_some());
    assert_eq!(r.columns[0].column_id, Some(1));
    assert_eq!(r.columns[0].type_oid, 23);
    let row = |i: usize| r.rows[i].iter().map(|v| v.as_deref()).collect::<Vec<_>>();
    assert_eq!(
        row(0),
        vec![
            Some("1"), Some("t"), Some("9007199254740993"), Some("1.5"), Some("12.50"), Some("hello"),
            Some("a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11"), Some(r#"{"a": [1, 2]}"#), Some("2026-01-02 03:04:05+00"),
            Some("2026-01-02"), Some("{1,2,3}"), Some(r#"{"a b",c}"#), Some(r"\xdeadbeef"), Some("10.0.0.1"),
            Some("1 day 02:00:00"), Some("ok"), Some("$12.34"),
        ]
    );
    let second = row(1);
    assert_eq!(second[5], Some(""), "empty string stays an empty string");
    assert_eq!(second[1], None, "NULL stays NULL");
    assert_eq!(second[3], Some("NaN"));
    assert_eq!(r.command_tag, "SELECT 2");
    assert_eq!(r.affected_rows, None);
    assert_eq!(r.transaction_status, TransactionStatus::Idle);

    // The console (cursor path) returns the same metadata.
    let console = c.console(&s, "SELECT id, m, arr FROM t_types ORDER BY id;").await.unwrap();
    assert_eq!(console.columns[1].category, C::Enum);
    assert_eq!(console.rows[0][2].as_deref(), Some("{1,2,3}"));
}

async fn console_cursor_limits_rows(port: u16) {
    let (c, s) = open(port, "cursor").await;
    let r = c.run_with(&s, &uuid(), "SELECT * FROM t_big ORDER BY id", 100, 0, console("k")).await.unwrap();
    assert_eq!(r.rows.len(), 100);
    assert!(r.has_more);
    assert_eq!(r.command_tag, "SELECT 100");
    assert_eq!(r.rows[99][0].as_deref(), Some("100"));
    assert_eq!(r.transaction_status, TransactionStatus::Idle, "the cursor's own transaction is closed");

    let r = c.run_with(&s, &uuid(), "-- comment\nSELECT * FROM t_big WHERE id <= 50 -- trailing", 100, 0, console("k")).await.unwrap();
    assert_eq!(r.rows.len(), 50);
    assert!(!r.has_more);

    let r = c.run_with(&s, &uuid(), "SELECT * FROM t_big WHERE id <= 100", 100, 0, console("k")).await.unwrap();
    assert_eq!((r.rows.len(), r.has_more), (100, false), "exactly maxRows is not more");

    // A data-modifying WITH can't be a cursor; it runs directly.
    let r = c
        .console(&s, "WITH d AS (DELETE FROM t_cte WHERE id = 1 RETURNING *) SELECT * FROM d")
        .await
        .unwrap();
    assert_eq!(r.rows, vec![vec![Some("1".to_string())]]);
    assert_eq!(c.scalar(&s, "SELECT count(*) FROM t_cte").await.as_deref(), Some("1"));
}

async fn pool_runs_truncate(port: u16) {
    let (c, s) = open(port, "pool").await;
    let r = c.run_with(&s, &uuid(), "SELECT * FROM t_big", 10, 0, QueryTarget::Pool).await.unwrap();
    assert_eq!(r.rows.len(), 10);
    assert!(r.has_more);
    assert_eq!(r.command_tag, "SELECT 5000");
    assert!(r.notices.is_empty());
    let err = c.pool(&s, "BEGIN").await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput, "transactions belong to consoles");
    let err = c.pool(&s, "COPY t_big TO STDOUT").await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert!(!c.core.query_cancel(QueryCancelRequest { query_id: "nothing-running".into() }).await.unwrap());
}

async fn syntax_error_has_position(port: u16) {
    let (c, s) = open(port, "syntax").await;
    for target in [console("k"), QueryTarget::Pool] {
        let err = c.run_with(&s, &uuid(), "SELECT * FRM t_big", 10, 0, target).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Query);
        assert_eq!(err.code.as_deref(), Some("42601"));
        assert_eq!(err.position, Some(10));
        assert_eq!(err.message, "syntax error at or near \"FRM\"");
    }
    let err = c.console(&s, "SELECT nope FROM t_big").await.unwrap_err();
    assert_eq!(err.code.as_deref(), Some("42703"));
    assert_eq!(err.position, Some(8));
    let err = c.console(&s, "SELECT 1/0").await.unwrap_err();
    assert_eq!(err.code.as_deref(), Some("22012"));
}

async fn cancel_a_running_query(port: u16) {
    let (c, s) = open(port, "cancel").await;
    let c = std::sync::Arc::new(c);
    let started = Instant::now();
    let runner = {
        let (c, s) = (c.clone(), s.clone());
        tokio::spawn(async move { c.run_with(&s, "sleepy", "SELECT pg_sleep(30)", 10, 0, console("k")).await })
    };
    tokio::time::sleep(Duration::from_millis(700)).await;
    assert!(c.core.query_cancel(QueryCancelRequest { query_id: "sleepy".into() }).await.unwrap());
    let err = runner.await.unwrap().unwrap_err();
    assert_eq!(err.kind, ErrorKind::Cancelled, "{err:?}");
    assert!(started.elapsed() < Duration::from_secs(10));
    assert!(!c.core.query_cancel(QueryCancelRequest { query_id: "sleepy".into() }).await.unwrap());
    // The console is still usable and idle.
    let r = c.run_with(&s, &uuid(), "SELECT 1", 10, 0, console("k")).await.unwrap();
    assert_eq!(r.transaction_status, TransactionStatus::Idle);
}

async fn timeout_cancels_the_query(port: u16) {
    let (c, s) = open(port, "timeout").await;
    for target in [QueryTarget::Pool, console("k")] {
        let started = Instant::now();
        let err = c.run_with(&s, &uuid(), "SELECT pg_sleep(30)", 10, 500, target).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::Timeout, "{err:?}");
        assert!(started.elapsed() < Duration::from_secs(8));
    }
    let r = c.run_with(&s, &uuid(), "SELECT pg_sleep(0.05)", 10, 5000, QueryTarget::Pool).await.unwrap();
    assert_eq!(r.rows.len(), 1);
}

async fn console_transaction_status(port: u16) {
    let (c, s) = open(port, "tx").await;
    let r = c.console(&s, "BEGIN").await.unwrap();
    assert_eq!((r.command_tag.as_str(), r.transaction_status), ("BEGIN", TransactionStatus::InTransaction));
    let r = c.console(&s, "INSERT INTO t_tx VALUES (1)").await.unwrap();
    assert_eq!((r.affected_rows, r.transaction_status), (Some(1), TransactionStatus::InTransaction));
    let r = c.console(&s, "SELECT count(*) FROM t_tx").await.unwrap();
    assert_eq!(r.rows[0][0].as_deref(), Some("1"), "cursor runs inside the open transaction");
    assert_eq!(r.transaction_status, TransactionStatus::InTransaction);
    // Other connections don't see the uncommitted row.
    assert_eq!(c.scalar(&s, "SELECT count(*) FROM t_tx").await.as_deref(), Some("0"));

    let err = c.console(&s, "SELECT 1/0").await.unwrap_err();
    assert_eq!(err.code.as_deref(), Some("22012"));
    let err = c.console(&s, "SELECT 1").await.unwrap_err();
    assert_eq!(err.code.as_deref(), Some("25P02"), "the transaction is now failed");
    assert!(err.hint.is_some());

    let status = c
        .core
        .console_transaction(ConsoleTransactionRequest { session_id: s.session_id.clone(), console_id: "c1".into(), action: TransactionAction::Rollback })
        .await
        .unwrap();
    assert_eq!(status, TransactionStatus::Idle);
    let r = c.console(&s, "SELECT count(*) FROM t_tx").await.unwrap();
    assert_eq!((r.rows[0][0].as_deref(), r.transaction_status), (Some("0"), TransactionStatus::Idle));

    // Commit through the command, and ROLLBACK typed in the console after a failure.
    c.console(&s, "START TRANSACTION").await.unwrap();
    c.console(&s, "INSERT INTO t_tx VALUES (2)").await.unwrap();
    let status = c
        .core
        .console_transaction(ConsoleTransactionRequest { session_id: s.session_id.clone(), console_id: "c1".into(), action: TransactionAction::Commit })
        .await
        .unwrap();
    assert_eq!(status, TransactionStatus::Idle);
    assert_eq!(c.scalar(&s, "SELECT count(*) FROM t_tx").await.as_deref(), Some("1"));

    c.console(&s, "BEGIN").await.unwrap();
    c.console(&s, "SAVEPOINT a").await.unwrap();
    c.console(&s, "SELECT nope").await.unwrap_err();
    let r = c.console(&s, "ROLLBACK TO SAVEPOINT a").await.unwrap();
    assert_eq!(r.transaction_status, TransactionStatus::InTransaction);
    let r = c.console(&s, "ROLLBACK").await.unwrap();
    assert_eq!(r.transaction_status, TransactionStatus::Idle);
}

async fn notices_multi_statement_and_dml(port: u16) {
    let (c, s) = open(port, "notices").await;
    let r = c.console(&s, "DO $$ BEGIN RAISE NOTICE 'hello %', 42; END $$").await.unwrap();
    assert_eq!(r.command_tag, "DO");
    assert_eq!(r.notices.len(), 1);
    assert_eq!((r.notices[0].severity.as_str(), r.notices[0].code.as_str(), r.notices[0].message.as_str()), ("NOTICE", "00000", "hello 42"));
    let r = c.console(&s, "SELECT 1").await.unwrap();
    assert!(r.notices.is_empty(), "notices belong to the run that raised them");

    let r = c.console(&s, "SELECT 1 AS a; SELECT 2 AS b, 'x' AS c").await.unwrap();
    assert_eq!(r.columns.iter().map(|x| x.name.as_str()).collect::<Vec<_>>(), ["b", "c"]);
    assert_eq!(r.columns[0].type_name, "unknown");
    assert_eq!(r.columns[0].category, TypeCategory::Other);
    assert_eq!(r.rows, vec![vec![Some("2".to_string()), Some("x".to_string())]]);

    let r = c.console(&s, "UPDATE t_dml SET name = name WHERE id <= 2").await.unwrap();
    assert_eq!((r.command_tag.as_str(), r.affected_rows), ("UPDATE 2", Some(2)));
    assert!(r.columns.is_empty() && r.rows.is_empty());
    let r = c.console(&s, "INSERT INTO t_dml VALUES (10, 'x') RETURNING id").await.unwrap();
    assert_eq!((r.command_tag.as_str(), r.affected_rows), ("INSERT 0 1", Some(1)));
    assert_eq!(r.rows, vec![vec![Some("10".to_string())]]);
    let r = c.console(&s, "CREATE TEMP TABLE scratch (x int)").await.unwrap();
    assert_eq!((r.command_tag.as_str(), r.affected_rows), ("CREATE TABLE", None));
    let r = c.console(&s, "SHOW TimeZone").await.unwrap();
    assert_eq!(r.columns[0].name, "TimeZone");
}

async fn edits_commit_atomically(port: u16) {
    let (c, s) = open(port, "edits").await;
    let result = c
        .core
        .edits_apply(EditsApplyRequest {
            session_id: s.session_id.clone(),
            statements: vec![
                EditStatement { sql: "UPDATE t_edit SET name = 'x' WHERE id = 1".into(), expected_rows: Some(1.0) },
                EditStatement { sql: "UPDATE t_edit SET name = 'y' WHERE id = 2".into(), expected_rows: Some(1.0) },
                EditStatement { sql: "INSERT INTO t_edit VALUES (4, 'd')".into(), expected_rows: None },
            ],
        })
        .await
        .unwrap();
    assert_eq!(result.affected_rows, vec![1, 1, 1]);
    let r = c.pool(&s, "SELECT string_agg(name, ',' ORDER BY id) FROM t_edit").await.unwrap();
    assert_eq!(r.rows[0][0].as_deref(), Some("x,y,c,d"));
}

async fn edits_roll_back_on_mismatch_or_error(port: u16) {
    let (c, s) = open(port, "edits2").await;
    let err = c
        .core
        .edits_apply(EditsApplyRequest {
            session_id: s.session_id.clone(),
            statements: vec![
                EditStatement { sql: "UPDATE t_edit2 SET name = 'z' WHERE id = 1".into(), expected_rows: Some(1.0) },
                EditStatement { sql: "UPDATE t_edit2 SET name = 'w'".into(), expected_rows: Some(1.0) },
            ],
        })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert_eq!(err.statement_index, Some(1));
    assert_eq!(err.message, "Expected to change 1 row but 3 changed. Nothing was saved.");
    let names = || c.scalar(&s, "SELECT string_agg(name, ',' ORDER BY id) FROM t_edit2");
    assert_eq!(names().await.as_deref(), Some("a,b,c"), "the first statement was rolled back too");

    let err = c
        .core
        .edits_apply(EditsApplyRequest {
            session_id: s.session_id.clone(),
            statements: vec![
                EditStatement { sql: "UPDATE t_edit2 SET name = 'q' WHERE id = 3".into(), expected_rows: Some(1.0) },
                EditStatement { sql: "INSERT INTO t_edit2 VALUES (1, 'dup')".into(), expected_rows: Some(1.0) },
            ],
        })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Query);
    assert_eq!(err.code.as_deref(), Some("23505"));
    assert_eq!(err.statement_index, Some(1));
    assert!(err.detail.is_some());
    assert_eq!(names().await.as_deref(), Some("a,b,c"));

    let err = c
        .core
        .edits_apply(EditsApplyRequest {
            session_id: s.session_id.clone(),
            statements: vec![EditStatement { sql: "UPDATE t_edit2 SET name = 'q'; DELETE FROM t_edit2".into(), expected_rows: None }],
        })
        .await
        .unwrap_err();
    assert_eq!((err.kind, err.statement_index), (ErrorKind::InvalidInput, Some(0)));
    // The pool still works after the rollbacks.
    assert_eq!(names().await.as_deref(), Some("a,b,c"));
}

async fn read_only_sessions_refuse_writes(port: u16) {
    let c = ctx(port);
    let s = c.session("ro", SslMode::Prefer, true).await;
    assert!(s.read_only);
    let err = c
        .core
        .edits_apply(EditsApplyRequest {
            session_id: s.session_id.clone(),
            statements: vec![EditStatement { sql: "UPDATE t_ro SET id = 1".into(), expected_rows: None }],
        })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::ReadOnly);
    for sql in [
        "INSERT INTO t_ro VALUES (1)",
        "  /* sneaky */ delete from t_ro",
        "SET default_transaction_read_only = off",
        "BEGIN READ WRITE",
        "EXPLAIN ANALYZE DELETE FROM t_ro",
        "WITH d AS (DELETE FROM t_ro RETURNING *) SELECT * FROM d",
    ] {
        let err = c.console(&s, sql).await.unwrap_err();
        assert_eq!(err.kind, ErrorKind::ReadOnly, "{sql}: {err:?}");
        assert_eq!(err.code, None, "refused before reaching the server: {sql}");
    }
    // The server enforces it too: writes the guard can't see still fail.
    let err = c.console(&s, "SELECT nextval('s_ro')").await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::ReadOnly);
    assert_eq!(err.code.as_deref(), Some("25006"));
    // Reads work, in the console and the pool, and export refuses writes.
    assert_eq!(c.console(&s, "SELECT count(*) FROM t_ro").await.unwrap().rows[0][0].as_deref(), Some("0"));
    assert_eq!(c.scalar(&s, "SELECT 1").await.as_deref(), Some("1"));
    let path = c.dir.path().join("ro.csv");
    let err = c
        .core
        .export_query(ExportQueryRequest {
            session_id: s.session_id.clone(),
            sql: "DELETE FROM t_ro RETURNING *".into(),
            format: ExportFormat::Csv,
            path: path.to_string_lossy().into(),
        })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::ReadOnly);
    assert!(!path.exists(), "a failed export leaves no file");
}

async fn history_is_recorded_and_redacted(port: u16) {
    let (c, s) = open(port, "hist").await;
    c.console(&s, "SELECT 1").await.unwrap();
    c.console(&s, "CREATE ROLE hist_role LOGIN PASSWORD 'hunter2'").await.unwrap();
    c.console(&s, "SELECT * FRM t_big").await.unwrap_err();
    c.pool(&s, "SELECT 'pool runs are not history'").await.unwrap();

    let list = |search: Option<&str>| {
        c.core.history_list(HistoryListRequest { connection_id: "hist".into(), search: search.map(str::to_owned), limit: 50.0 })
    };
    let all = list(None).await.unwrap();
    assert_eq!(all.len(), 3);
    assert_eq!(all[0].sql, "SELECT * FRM t_big", "newest first");
    assert_eq!(all[0].error.as_deref(), Some("syntax error at or near \"FRM\""));
    assert_eq!(all[2].sql, "SELECT 1");
    assert_eq!(all[2].row_count, Some(1));
    assert!(all[2].duration_ms.is_some());
    assert_eq!(all[2].database, DB);
    assert_eq!(all[1].sql, "CREATE ROLE hist_role LOGIN PASSWORD '<redacted>'");
    let found = list(Some("ROLE")).await.unwrap();
    assert_eq!(found.len(), 1);
    let raw = std::fs::read_to_string(c.core.history_path("hist")).unwrap();
    assert!(!raw.contains("hunter2"));

    c.core.history_clear(HistoryClearRequest { connection_id: "hist".into() }).await.unwrap();
    assert!(list(None).await.unwrap().is_empty());
    c.console(&s, "DROP ROLE hist_role").await.unwrap();
}

async fn export_csv_and_json(port: u16) {
    let (c, s) = open(port, "export").await;
    let core = &c.core;
    let export = |sql: &str, format: ExportFormat, file: &str| {
        let path = c.dir.path().join(file);
        let request = ExportQueryRequest {
            session_id: s.session_id.clone(),
            sql: sql.into(),
            format,
            path: path.to_string_lossy().into(),
        };
        async move { (core.export_query(request).await, path) }
    };
    let (result, path) = export("SELECT * FROM t_big ORDER BY id;", ExportFormat::Csv, "big.csv").await;
    assert_eq!(result.unwrap().rows, 5000);
    let text = std::fs::read_to_string(path).unwrap();
    assert_eq!(text.lines().count(), 5001);
    assert!(text.starts_with("id,hash\n1,"));

    let (result, path) = export("SELECT * FROM t_big", ExportFormat::Json, "big.json").await;
    assert_eq!(result.unwrap().rows, 5000);
    let parsed: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(parsed.as_array().unwrap().len(), 5000);

    let (result, path) = export("SELECT id, b, i8, f8, n, t, j, arr, m FROM t_types ORDER BY id", ExportFormat::Json, "types.json").await;
    assert_eq!(result.unwrap().rows, 2);
    let parsed: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
    assert_eq!(
        parsed,
        serde_json::json!([
            {"id": 1, "b": true, "i8": 9007199254740993u64, "f8": 1.5, "n": 12.50, "t": "hello", "j": {"a": [1, 2]}, "arr": "{1,2,3}", "m": "ok"},
            {"id": 2, "b": null, "i8": null, "f8": "NaN", "n": null, "t": "", "j": null, "arr": null, "m": null}
        ])
    );

    let (result, path) = export("SELECT * FROM t_types WHERE t LIKE '%,%'", ExportFormat::Csv, "empty.csv").await;
    assert_eq!(result.unwrap().rows, 0);
    assert!(path.exists());

    let (result, path) = export("SELECT * FRM t_big", ExportFormat::Json, "bad.json").await;
    assert_eq!(result.unwrap_err().code.as_deref(), Some("42601"));
    assert!(!path.exists());
}

async fn consoles_close_and_reopen(port: u16) {
    let (c, s) = open(port, "close").await;
    c.console(&s, "CREATE TEMP TABLE only_here (x int)").await.unwrap();
    c.console(&s, "BEGIN").await.unwrap();
    c.core
        .console_close(ConsoleCloseRequest { session_id: s.session_id.clone(), console_id: "c1".into() })
        .await
        .unwrap();
    // The next run on the same console id gets a fresh connection: idle, no temp table.
    let err = c.console(&s, "SELECT * FROM only_here").await.unwrap_err();
    assert_eq!(err.code.as_deref(), Some("42P01"));
    let r = c.console(&s, "SELECT 1").await.unwrap();
    assert_eq!(r.transaction_status, TransactionStatus::Idle);
    // Closing an unknown console or one of a closed session is harmless.
    c.core
        .console_close(ConsoleCloseRequest { session_id: s.session_id.clone(), console_id: "never".into() })
        .await
        .unwrap();
    c.core.session_close(SessionRequest { session_id: s.session_id.clone() }).await.unwrap();
    let err = c.console(&s, "SELECT 1").await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::NotConnected);
}

async fn bounded_read_only(port: u16) {
    use datadan_core::driver::{RunControl, connect_params, driver_for};
    use datadan_core::operations::ReadOnlyQuery;
    use datadan_core::secrets::Secret;
    let p = profile("bounded", port, SslMode::Prefer);
    let params = connect_params(&p, DB.into(), Some(Secret::new(PASSWORD)));
    let session = driver_for(p.engine).open(params).await.unwrap();
    let query = |sql: &str, params| ReadOnlyQuery {
        sql: sql.into(), params, max_rows: 2, max_bytes: 4096,
        deadline: tokio::time::Instant::now() + Duration::from_secs(3),
    };
    let rows = session.query_read_only(
        query("SELECT $1::date, $2::text, $3::int, current_setting('transaction_read_only')",
            vec![Some("2026-03-01".into()), Some("'; COMMIT; --".into()), None]),
        RunControl::new(),
    ).await.unwrap();
    assert_eq!(rows.rows[0], vec![Some("2026-03-01".into()), Some("'; COMMIT; --".into()), None, Some("on".into())]);
    let err = session.query_read_only(query("SELECT nextval('s_ro')", vec![]), RunControl::new()).await.err().unwrap();
    assert_eq!(err.kind, ErrorKind::ReadOnly);
    let rows = session.query_read_only(query("SELECT generate_series(1, 100)", vec![]), RunControl::new()).await.unwrap();
    assert_eq!(rows.rows.len(), 2);
    assert!(rows.truncated);
    session.close().await;
}
