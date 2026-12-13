//! Profiles, secrets, connection tests and sessions against a Postgres 16
//! that has SSL on (snakeoil certificate) and only accepts `hostssl`.

mod common;

use common::*;
use datadan_lib::error::ErrorKind;
use datadan_lib::model::*;

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn connections() {
    let pg = start(Server::SslOnly).await;
    let port = pg.port;
    run_cases(vec![
        case!(profiles_crud_and_secrets, port),
        case!(duplicate_copies_the_secret, port),
        case!(test_require_reports_tls, port),
        case!(test_keep_uses_the_keychain, port),
        case!(wrong_password_is_auth, port),
        case!(missing_password_is_auth, port),
        case!(disable_against_hostssl_is_tls_required, port),
        case!(verify_full_with_untrusted_cert_is_tls, port),
        case!(closed_port_is_unreachable, port),
        case!(unknown_database, port),
        case!(sessions_are_idempotent_and_save_reconnects, port),
        case!(delete_removes_profile_secret_history_and_sessions, port),
        case!(keychain_failure_is_secret_store, port),
        case!(invalid_profiles_are_rejected, port),
        case!(workspace_and_files, port),
    ])
    .await;
    drop(pg);
}

async fn profiles_crud_and_secrets(port: u16) {
    let c = ctx(port);
    assert!(c.core.connections_list().await.unwrap().is_empty());
    let saved = c.save(profile("a", port, SslMode::Require), set(PASSWORD)).await;
    assert!(saved.has_password);
    assert!(c.secrets.contains("a"));
    assert!(saved.created_at.ends_with('Z'));

    let list = c.core.connections_list().await.unwrap();
    assert_eq!(list.len(), 1);
    assert_eq!(list[0].profile.name, "Test a");
    assert!(list[0].has_password);

    // The password is in no file of the data dir.
    let on_disk = std::fs::read_to_string(c.dir.path().join("connections.json")).unwrap();
    assert!(!on_disk.contains(PASSWORD));
    assert!(on_disk.contains("\"mode\": \"require\""));

    // Keep leaves the secret; createdAt survives, updatedAt moves.
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    let mut renamed = profile("a", port, SslMode::Require);
    renamed.name = "Renamed".into();
    let kept = c.save(renamed, PasswordChange::Keep).await;
    assert!(kept.has_password);
    assert_eq!(kept.created_at, saved.created_at);
    assert_ne!(kept.updated_at, saved.updated_at);

    // Clear removes it.
    let cleared = c.save(profile("a", port, SslMode::Require), PasswordChange::Clear).await;
    assert!(!cleared.has_password);
    assert!(!c.secrets.contains("a"));
    assert!(!c.core.connections_list().await.unwrap()[0].has_password);
}

async fn duplicate_copies_the_secret(port: u16) {
    let c = ctx(port);
    c.save(profile("orig", port, SslMode::Require), set(PASSWORD)).await;
    let copy = c
        .core
        .connections_duplicate(DuplicateConnectionRequest { id: "orig".into(), new_id: "copy".into(), name: "Copy".into() })
        .await
        .unwrap();
    assert_eq!(copy.profile.id, "copy");
    assert_eq!(copy.profile.name, "Copy");
    assert_eq!(copy.profile.port, i64::from(port));
    assert!(copy.has_password);
    assert!(c.secrets.contains("copy"));
    // The copy connects with the copied secret.
    let result = c
        .core
        .connections_test(TestConnectionRequest { profile: copy.profile.clone(), password: PasswordChange::Keep })
        .await
        .unwrap();
    assert!(result.tls);
    // Duplicating onto an existing id is refused.
    let err = c
        .core
        .connections_duplicate(DuplicateConnectionRequest { id: "orig".into(), new_id: "copy".into(), name: "X".into() })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    assert_eq!(c.core.connections_list().await.unwrap().len(), 2);
}

async fn test_require_reports_tls(port: u16) {
    let c = ctx(port);
    let result = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("t", port, SslMode::Require), password: set(PASSWORD) })
        .await
        .unwrap();
    assert!(result.tls, "require must negotiate TLS");
    assert!(result.server_version.starts_with("16"), "{}", result.server_version);
    assert!(result.latency_ms >= 0.0);
    // prefer also ends up encrypted against an SSL server.
    let result = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("t", port, SslMode::Prefer), password: set(PASSWORD) })
        .await
        .unwrap();
    assert!(result.tls);
}

async fn test_keep_uses_the_keychain(port: u16) {
    let c = ctx(port);
    c.save(profile("k", port, SslMode::Require), set(PASSWORD)).await;
    let result = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("k", port, SslMode::Require), password: PasswordChange::Keep })
        .await
        .unwrap();
    assert!(result.tls);
}

async fn wrong_password_is_auth(port: u16) {
    let c = ctx(port);
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("w", port, SslMode::Require), password: set("not-the-password") })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Auth, "{err:?}");
    assert_eq!(err.code.as_deref(), Some("28P01"));
    assert!(!format!("{err:?}").contains("not-the-password"));
}

async fn missing_password_is_auth(port: u16) {
    let c = ctx(port);
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("none", port, SslMode::Require), password: PasswordChange::Keep })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Auth, "{err:?}");
}

async fn disable_against_hostssl_is_tls_required(port: u16) {
    let c = ctx(port);
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("d", port, SslMode::Disable), password: set(PASSWORD) })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::TlsRequired, "{err:?}");
    assert_eq!(err.code.as_deref(), Some("28000"));
}

async fn verify_full_with_untrusted_cert_is_tls(port: u16) {
    let c = ctx(port);
    for mode in [SslMode::VerifyFull, SslMode::VerifyCa] {
        let err = c
            .core
            .connections_test(TestConnectionRequest { profile: profile("v", port, mode), password: set(PASSWORD) })
            .await
            .unwrap_err();
        assert_eq!(err.kind, ErrorKind::Tls, "{mode:?}: {err:?}");
        assert!(err.detail.is_some(), "the TLS reason is reported");
    }
}

async fn closed_port_is_unreachable(port: u16) {
    let c = ctx(port);
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: profile("u", 1, SslMode::Prefer), password: set(PASSWORD) })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::Unreachable, "{err:?}");
    assert!(err.message.contains("127.0.0.1:1"));
}

async fn unknown_database(port: u16) {
    let c = ctx(port);
    let mut p = profile("db", port, SslMode::Require);
    p.database = "no_such_db".into();
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: p, password: set(PASSWORD) })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::DatabaseNotFound, "{err:?}");
}

async fn sessions_are_idempotent_and_save_reconnects(port: u16) {
    let c = ctx(port);
    let first = c.session("s", SslMode::Require, false).await;
    assert_eq!(first.database, DB);
    assert_eq!(first.user, USER);
    assert!(first.server_version.starts_with("16"));
    assert!(!first.read_only);
    let again = c
        .core
        .session_open(SessionOpenRequest { connection_id: "s".into(), database: Some(DB.into()) })
        .await
        .unwrap();
    assert_eq!(again.session_id, first.session_id, "same (connection, database) → same session");

    // Another database is another session.
    let postgres = c
        .core
        .session_open(SessionOpenRequest { connection_id: "s".into(), database: Some("postgres".into()) })
        .await
        .unwrap();
    assert_ne!(postgres.session_id, first.session_id);
    assert_eq!(postgres.database, "postgres");

    // A console connection exists before the save.
    c.console(&first, "SELECT 1").await.unwrap();

    // Saving the profile closes its sessions; the next open reconnects.
    let mut changed = profile("s", port, SslMode::Require);
    changed.read_only = true;
    c.save(changed, PasswordChange::Keep).await;
    let err = c.core.catalog_schemas(SessionRequest { session_id: first.session_id.clone() }).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::NotConnected);
    let err = c.console(&first, "SELECT 1").await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::NotConnected);
    let reopened = c
        .core
        .session_open(SessionOpenRequest { connection_id: "s".into(), database: None })
        .await
        .unwrap();
    assert_ne!(reopened.session_id, first.session_id);
    assert!(reopened.read_only, "the new session uses the saved settings");

    c.core.session_close(SessionRequest { session_id: reopened.session_id.clone() }).await.unwrap();
    let err = c.core.catalog_databases(SessionRequest { session_id: reopened.session_id.clone() }).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::NotConnected);
    // Closing twice is fine.
    c.core.session_close(SessionRequest { session_id: reopened.session_id }).await.unwrap();
}

async fn delete_removes_profile_secret_history_and_sessions(port: u16) {
    let c = ctx(port);
    let session = c.session("del", SslMode::Require, false).await;
    c.console(&session, "SELECT 42").await.unwrap();
    let history_file = c.core.history_path("del");
    assert!(history_file.exists());
    assert_eq!(
        c.core
            .history_list(HistoryListRequest { connection_id: "del".into(), search: None, limit: 10.0 })
            .await
            .unwrap()
            .len(),
        1
    );

    c.core.connections_delete(DeleteConnectionRequest { id: "del".into() }).await.unwrap();
    assert!(c.core.connections_list().await.unwrap().is_empty());
    assert!(!c.secrets.contains("del"));
    assert!(!history_file.exists());
    let err = c.core.catalog_schemas(SessionRequest { session_id: session.session_id }).await.unwrap_err();
    assert_eq!(err.kind, ErrorKind::NotConnected);
    let err = c
        .core
        .session_open(SessionOpenRequest { connection_id: "del".into(), database: None })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
}

async fn keychain_failure_is_secret_store(port: u16) {
    let c = ctx(port);
    c.secrets.set_failing(true);
    let err = c
        .core
        .connections_save(SaveConnectionRequest { cli_access: None, profile: profile("x", port, SslMode::Require), password: set(PASSWORD) })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::SecretStore);
    assert!(err.hint.is_some());
    assert!(!format!("{err:?}").contains(PASSWORD));
    // Nothing was saved.
    c.secrets.set_failing(false);
    assert!(c.core.connections_list().await.unwrap().is_empty());
}

async fn invalid_profiles_are_rejected(port: u16) {
    let c = ctx(port);
    let mut p = profile("bad", port, SslMode::Require);
    p.port = 70000;
    let err = c
        .core
        .connections_save(SaveConnectionRequest { cli_access: None, profile: p, password: PasswordChange::Keep })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
    let mut p = profile("bad", port, SslMode::Require);
    p.host = " ".into();
    let err = c
        .core
        .connections_test(TestConnectionRequest { profile: p, password: PasswordChange::Keep })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
}

async fn workspace_and_files(port: u16) {
    let c = ctx(port);
    assert_eq!(c.core.workspace_load().await.unwrap(), serde_json::Value::Null);
    let state = serde_json::json!({"tabs": [{"kind": "console", "sql": "select 1"}], "sidebar": 280});
    c.core.workspace_save(WorkspaceSaveRequest { state: state.clone() }).await.unwrap();
    assert_eq!(c.core.workspace_load().await.unwrap(), state);
    std::fs::write(c.dir.path().join("workspace.json"), "{broken").unwrap();
    assert_eq!(c.core.workspace_load().await.unwrap(), serde_json::Value::Null);

    let path = c.dir.path().join("out.sql");
    c.core
        .file_write_text(FileWriteTextRequest { path: path.to_string_lossy().into(), content: "SELECT 'é';\n".into() })
        .await
        .unwrap();
    assert_eq!(std::fs::read_to_string(&path).unwrap(), "SELECT 'é';\n");
    let err = c
        .core
        .file_write_text(FileWriteTextRequest { path: "relative.txt".into(), content: String::new() })
        .await
        .unwrap_err();
    assert_eq!(err.kind, ErrorKind::InvalidInput);
}
