//! Real subprocess, isolated OS app-data paths. Live tests use disposable
//! PostgreSQL with trust authentication and an empty keychain entry.
#![cfg(unix)]
use datadan_core::model::*;
use datadan_core::profiles::ProfileStore;
use datadan_core::projects::{ProjectStore, migrate};
use datadan_core::secrets::KEYCHAIN_SERVICE;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::PathBuf,
    process::{Command, Output, Stdio},
};

struct Home(tempfile::TempDir);

impl Home {
    fn new() -> Self {
        Self(tempfile::tempdir().unwrap())
    }
    fn data(&self) -> PathBuf {
        let root = self.0.path();
        if cfg!(target_os = "macos") {
            root.join("Library/Application Support")
        } else {
            root.to_owned()
        }
        .join(KEYCHAIN_SERVICE)
    }
    fn command(&self) -> Command {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_datadan-cli"));
        cmd.env_remove("DATADAN_DEV_DATA_DIR");
        if cfg!(debug_assertions) && std::env::var_os("DATADAN_TEST_KEYCHAIN").is_none() {
            cmd.env("DATADAN_DEV_DATA_DIR", self.data());
        }
        cmd.env("XDG_DATA_HOME", self.0.path())
            .env("HOME", self.0.path())
            .env("NO_COLOR", "1");
        cmd
    }
    fn call(&self, args: &[&str], exit: i32) -> Value {
        let out = self.command().args(args).arg("--json").output().unwrap();
        response(out, exit)
    }
    fn profiles(&self, port: u16) {
        let store = ProfileStore::new(&self.data());
        migrate(&store, &ProjectStore::new(&self.data())).unwrap();
        for (id, level) in [
            ("sql", CliAccess::ReadOnly),
            ("meta", CliAccess::Catalog),
            ("denied", CliAccess::Disabled),
        ] {
            let profile = ConnectionProfileInput {
                id: format!("dd-test-{}-{id}", std::process::id()),
                project_id: DEFAULT_PROJECT_ID.into(),
                engine: Engine::Postgres,
                name: if id == "denied" {
                    "never-show".into()
                } else {
                    "Local\x1b[31m".into()
                },
                color: ColorTag::Blue,
                host: "127.0.0.1".into(),
                port: port.into(),
                database: "postgres".into(),
                user: "postgres".into(),
                ssl: SslSettings {
                    mode: SslMode::Disable,
                    ca_cert_path: None,
                },
                connect_timeout_sec: 3,
                environment: Some(Environment {
                    label: "Production".into(),
                    confirm_sql: true,
                    confirm_edits: true,
                }),
                read_only: false,
                transport: Transport::Direct,
            };
            store.save(profile, Some(level)).unwrap();
        }
    }
}

fn response(out: Output, exit: i32) -> Value {
    assert_eq!(out.status.code(), Some(exit), "{out:?}");
    let (data, empty) = if exit == 0 {
        (out.stdout, out.stderr)
    } else {
        (out.stderr, out.stdout)
    };
    assert!(empty.is_empty(), "{empty:?}");
    assert!(!data.contains(&27));
    let v: Value = serde_json::from_slice(&data).unwrap();
    assert_eq!(v["version"], 1);
    v
}

#[test]
fn offline_contract() {
    let h = Home::new();
    for args in [vec!["--version"], vec!["query", "--help"], vec!["completions", "bash"]] {
        let out = h.command().args(args).output().unwrap();
        assert!(out.status.success() && !out.stdout.is_empty() && out.stderr.is_empty());
    }
    assert!(!h.data().exists());
    assert_eq!(h.call(&["query", "TOP_SECRET"], 2)["error"]["code"], "usage");
    h.profiles(1);
    let file = h.data().join("connections.json");
    let original = fs::read(&file).unwrap();
    let list = h.call(&["connections", "list", "--project", "Default project"], 0);
    assert_eq!(list["rowCount"], 2);
    for key in ["never-show", "127.0.0.1", "password", "user", "host"] {
        assert!(!list.to_string().contains(key))
    }
    let out = h.command().args(["connections", "list"]).output().unwrap();
    assert!(!out.stdout.contains(&27));
    assert_eq!(
        h.call(&["schemas", "-c", "Local\x1b[31m"], 2)["error"]["code"],
        "ambiguous"
    );
    for suffix in ["denied", "meta"] {
        let id = format!("dd-test-{}-{suffix}", std::process::id());
        assert_eq!(
            h.call(&["query", "-c", &id, "select 1"], 3),
            serde_json::from_str::<Value>(include_str!("v1/access.json")).unwrap()
        );
    }
    let id = format!("dd-test-{}-sql", std::process::id());
    h.call(&["schemas", "-c", &id, "-d", "other"], 3);
    // Even an approved SQL profile must reject writes before trying port 1.
    h.call(&["query", "-c", &id, "drop table sales.orders"], 3);
    h.call(&["query", "-c", &id, "select 1; select 2"], 3);
    h.call(&["query", "-c", &id, "commit"], 3);
    assert_eq!(original, fs::read(&file).unwrap());
    for bytes in [
        br#"{"version":1,"profiles":[]}"#.as_slice(),
        br#"{"version":99,"profiles":[]}"#,
        b"broken",
    ] {
        fs::write(&file, bytes).unwrap();
        assert_eq!(h.call(&["connections", "list"], 1)["error"]["code"], "configuration");
        assert_eq!(fs::read(&file).unwrap(), bytes);
    }
}

#[test]
fn postgres_contract() {
    let Ok(port) = std::env::var("DATADAN_TEST_PORT") else {
        return;
    };
    let h = Home::new();
    h.profiles(port.parse().unwrap());
    let id = format!("dd-test-{}-sql", std::process::id());
    let meta = format!("dd-test-{}-meta", std::process::id());
    let query = |sql: &str, exit| h.call(&["query", "-c", &id, sql], exit);
    let v = query("select 9007199254740993::int8 as n, null::text as n;", 0);
    assert_eq!(v, serde_json::from_str::<Value>(include_str!("v1/query.json")).unwrap());
    assert_eq!(
        query("select current_setting('transaction_read_only')", 0)["rows"],
        json!([["on"]])
    );
    for sql in [
        "delete from sales.orders",
        "commit",
        "select 1; select 2",
        "with data as (delete from sales.orders returning *) select * from data",
    ] {
        assert_eq!(query(sql, 3)["error"]["code"], "access")
    }
    let err = query("select 'TOP_SECRET'::int", 5);
    assert!(!err.to_string().contains("TOP_SECRET"));
    assert_eq!(err["error"]["sqlstate"], "22P02");
    assert_eq!(query("select (", 5)["error"]["sqlstate"], "42601");
    let v = h.call(&["describe", "sales.orders", "-c", &meta], 0);
    assert!(
        v["relationships"]
            .as_array()
            .unwrap()
            .iter()
            .any(|f| f["refTable"] == "users" && f["refSchema"] == "public")
    );
    for cmd in ["relationships", "indexes"] {
        assert!(
            h.call(&[cmd, "sales.orders", "-c", &meta], 0)["rowCount"]
                .as_u64()
                .unwrap()
                > 0
        )
    }
    h.call(&["schemas", "-c", &meta], 0);
    h.call(&["objects", "sales", "-c", &meta], 0);
    let path = h.0.path().join("report file.sql");
    fs::write(&path, "select generate_series(1,10000000)").unwrap();
    let v = h.call(
        &["query", "-c", &id, "--file", path.to_str().unwrap(), "--max-rows", "3"],
        0,
    );
    assert_eq!(v["rowCount"], 3);
    assert_eq!(v["truncated"], true);
    let v = h.call(
        &[
            "query",
            "-c",
            &id,
            "select repeat(chr(10),80) from generate_series(1,10)",
            "--max-bytes",
            "300",
        ],
        0,
    );
    assert_eq!(v["rowCount"], 1);
    assert_eq!(v["truncated"], true);
    assert_eq!(
        h.call(&["query", "-c", &id, "select repeat('x',400)", "--max-bytes", "300"], 2)["error"]["code"],
        "output_limit"
    );
    let mut child = h
        .command()
        .args(["query", "-c", &id, "--json"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(b"SELECT day, revenue FROM analytics.daily_revenue ORDER BY day LIMIT 1")
        .unwrap();
    assert_eq!(response(child.wait_with_output().unwrap(), 0)["rowCount"], 1);
    let mut child = h
        .command()
        .args(["query", "-c", &id, "select repeat('x',500000)", "--json"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    drop(child.stdout.take());
    let out = child.wait_with_output().unwrap();
    assert!(out.status.success() && out.stderr.is_empty());
    assert_eq!(
        h.call(&["query", "-c", &id, "select pg_sleep(20)", "--timeout-ms", "500"], 6)["error"]["code"],
        "timeout"
    );
    let child = h
        .command()
        .args(["query", "-c", &id, "select pg_sleep(30)", "--json"])
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    let running = "select count(*) from pg_stat_activity where query like 'FETCH FORWARD%' and wait_event = 'PgSleep' and pid <> pg_backend_pid()";
    for _ in 0..20 {
        if query(running, 0)["rows"] == json!([["1"]]) {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
    assert_eq!(query(running, 0)["rows"], json!([["1"]]));
    assert!(
        Command::new("kill")
            .args(["-INT", &child.id().to_string()])
            .status()
            .unwrap()
            .success()
    );
    assert_eq!(
        response(child.wait_with_output().unwrap(), 130)["error"]["code"],
        "cancelled"
    );
    assert_eq!(query(running, 0)["rows"], json!([["0"]]));
}
