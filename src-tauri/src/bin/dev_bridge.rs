//! Development-only HTTP bridge: serves [`AppCore`] on 127.0.0.1 so the Vite dev
//! page (`http://localhost:1420/?bridge=http://127.0.0.1:4777`) can use the real
//! backend without the Tauri window, for end-to-end tests in a headless
//! browser. Built only with `--features dev-bridge`; never part of the app.
//!
//! `POST /invoke/<command>` takes the same JSON the Tauri command takes
//! (`{"request": …}` or nothing) and answers with its JSON result, or status
//! 400 and the serialised `AppError`.
//!
//! Options: `--port <n>` (4777), `--data-dir <path>` (a temporary folder),
//! `--keychain` to use the OS keychain instead of an in-memory secret store.
//!
//! Requests from any browser origin other than `http://localhost:1420` get 403.

use std::sync::Arc;

use datadan_lib::app::AppCore;
use datadan_lib::error::AppError;
use datadan_lib::secrets::{KEYCHAIN_SERVICE, KeyringSecretStore, MemorySecretStore, SecretStore};
use serde::de::DeserializeOwned;
use serde_json::Value;

/// The Vite dev page: the only browser origin the bridge answers.
const DEV_ORIGIN: &str = "http://localhost:1420";

fn arg(name: &str) -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    args.iter().position(|a| a == name).and_then(|i| args.get(i + 1).cloned())
}

fn request<T: DeserializeOwned>(body: &Value) -> Result<T, AppError> {
    serde_json::from_value(body.get("request").cloned().unwrap_or(Value::Null))
        .map_err(|error| AppError::invalid_input(format!("bad request: {error}")))
}

fn json<T: serde::Serialize>(result: Result<T, AppError>) -> Result<Value, AppError> {
    result.map(|value| serde_json::to_value(value).unwrap_or(Value::Null))
}

async fn dispatch(core: &AppCore, command: &str, body: &Value) -> Result<Value, AppError> {
    match command {
        "cli_manage" => Err(AppError::invalid_input("Open installed Desktop to manage the CLI.")),
        "projects_list" => json(core.projects_list().await),
        "projects_save" => json(core.projects_save(request(body)?).await),
        "projects_delete" => json(core.projects_delete(request(body)?).await),
        "project_icon_set_file" => json(core.project_icon_set_file(request(body)?).await),
        "project_icon_set_url" => json(core.project_icon_set_url(request(body)?).await),
        "project_icon_clear" => json(core.project_icon_clear(request(body)?).await),
        "project_icon_preview" => json(core.project_icon_preview(request(body)?).await),
        "project_icon_set_data" => json(core.project_icon_set_data(request(body)?).await),
        "connections_list" => json(core.connections_list().await),
        "connections_save" => json(core.connections_save(request(body)?).await),
        "connections_duplicate" => json(core.connections_duplicate(request(body)?).await),
        "connections_delete" => json(core.connections_delete(request(body)?).await),
        "connections_test" => json(core.connections_test(request(body)?).await),
        "session_open" => json(core.session_open(request(body)?).await),
        "session_close" => json(core.session_close(request(body)?).await),
        "catalog_databases" => json(core.catalog_databases(request(body)?).await),
        "catalog_schemas" => json(core.catalog_schemas(request(body)?).await),
        "catalog_objects" => json(core.catalog_objects(request(body)?).await),
        "catalog_details" => json(core.catalog_details(request(body)?).await),
        "catalog_diagram" => json(core.catalog_diagram(request(body)?).await),
        "catalog_completion" => json(core.catalog_completion(request(body)?).await),
        "query_run" => json(core.query_run(request(body)?).await),
        "query_cancel" => json(core.query_cancel(request(body)?).await),
        "console_transaction" => json(core.console_transaction(request(body)?).await),
        "console_close" => json(core.console_close(request(body)?).await),
        "edits_apply" => json(core.edits_apply(request(body)?).await),
        "history_list" => json(core.history_list(request(body)?).await),
        "history_clear" => json(core.history_clear(request(body)?).await),
        "workspace_load" => json(core.workspace_load().await),
        "workspace_save" => json(core.workspace_save(request(body)?).await),
        "export_query" => json(core.export_query(request(body)?).await),
        "file_write_text" => json(core.file_write_text(request(body)?).await),
        other => Err(AppError::invalid_input(format!("unknown command {other}"))),
    }
}

fn main() {
    let port = arg("--port").unwrap_or_else(|| "4777".into());
    let data_dir = arg("--data-dir")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::env::temp_dir().join(format!("datadan-bridge-{}", std::process::id())));
    let secrets: Arc<dyn SecretStore> = if std::env::args().any(|a| a == "--keychain") {
        Arc::new(KeyringSecretStore::new(KEYCHAIN_SERVICE))
    } else {
        Arc::new(MemorySecretStore::new())
    };
    let runtime = tokio::runtime::Runtime::new().expect("tokio runtime");
    let core = Arc::new(AppCore::new(data_dir.clone(), secrets));
    let server = tiny_http::Server::http(format!("127.0.0.1:{port}")).expect("bind the bridge port");
    eprintln!("DataDan dev bridge on http://127.0.0.1:{port} (data dir {})", data_dir.display());
    for mut req in server.incoming_requests() {
        let core = Arc::clone(&core);
        let handle = runtime.handle().clone();
        std::thread::spawn(move || {
            let cors = [
                tiny_http::Header::from_bytes("Access-Control-Allow-Origin", DEV_ORIGIN).expect("header"),
                tiny_http::Header::from_bytes("Access-Control-Allow-Headers", "content-type").expect("header"),
                tiny_http::Header::from_bytes("Access-Control-Allow-Methods", "POST, OPTIONS").expect("header"),
                tiny_http::Header::from_bytes("Content-Type", "application/json").expect("header"),
            ];
            let respond = |req: tiny_http::Request, status: u16, body: String| {
                let mut response = tiny_http::Response::from_string(body).with_status_code(status);
                for header in cors.iter().cloned() {
                    response.add_header(header);
                }
                let _ = req.respond(response);
            };
            // Browsers send Origin on every cross-origin request and on every POST, and CORS
            // alone does not stop a page elsewhere from sending a simple POST (it only hides
            // the answer). Refuse any browser origin but the Vite dev page; clients that
            // send no Origin (curl, test scripts) already have local access.
            let origin = req.headers().iter().find(|h| h.field.equiv("Origin")).map(|h| h.value.as_str().to_owned());
            if origin.as_deref().is_some_and(|o| o != DEV_ORIGIN) {
                return respond(req, 403, r#"{"error":"origin not allowed"}"#.into());
            }
            if req.method() == &tiny_http::Method::Options {
                return respond(req, 204, String::new());
            }
            let Some(command) = req.url().strip_prefix("/invoke/").map(str::to_owned) else {
                return respond(req, 404, "{}".into());
            };
            let mut text = String::new();
            let _ = req.as_reader().read_to_string(&mut text);
            let body: Value = if text.trim().is_empty() { Value::Null } else { serde_json::from_str(&text).unwrap_or(Value::Null) };
            match handle.block_on(dispatch(&core, &command, &body)) {
                Ok(value) => respond(req, 200, value.to_string()),
                Err(error) => respond(req, 400, serde_json::to_string(&error).unwrap_or_else(|_| "{}".into())),
            }
        });
    }
}
