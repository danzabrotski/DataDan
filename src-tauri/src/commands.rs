//! Thin `#[tauri::command]` wrappers over [`AppCore`]. Each takes one argument
//! named `request` (except `projects_list`, `connections_list` and `workspace_load`), returns
//! `Result<T, AppError>`, and logs its name, duration and error kind only —
//! never SQL, values, passwords or connection details.

use std::future::Future;
use std::time::Instant;

use tauri::State;

use crate::app::AppCore;
use crate::error::AppError;
use crate::model::*;

async fn logged<T>(command: &'static str, run: impl Future<Output = Result<T, AppError>>) -> Result<T, AppError> {
    let started = Instant::now();
    let result = run.await;
    let duration_ms = started.elapsed().as_millis() as u64;
    match &result {
        Ok(_) => tracing::debug!(command, duration_ms, "command ok"),
        Err(err) => tracing::warn!(command, duration_ms, kind = ?err.kind, "command failed"),
    }
    result
}

type Core<'a> = State<'a, AppCore>;

#[tauri::command]
pub async fn projects_list(core: Core<'_>) -> Result<Vec<Project>, AppError> {
    logged("projects_list", core.projects_list()).await
}

#[tauri::command]
pub async fn projects_save(core: Core<'_>, request: SaveProjectRequest) -> Result<Project, AppError> {
    logged("projects_save", core.projects_save(request)).await
}

#[tauri::command]
pub async fn projects_delete(core: Core<'_>, request: DeleteProjectRequest) -> Result<(), AppError> {
    logged("projects_delete", core.projects_delete(request)).await
}

#[tauri::command]
pub async fn project_icon_set_file(core: Core<'_>, request: SetProjectIconFileRequest) -> Result<Project, AppError> {
    logged("project_icon_set_file", core.project_icon_set_file(request)).await
}

#[tauri::command]
pub async fn project_icon_set_url(core: Core<'_>, request: SetProjectIconUrlRequest) -> Result<Project, AppError> {
    logged("project_icon_set_url", core.project_icon_set_url(request)).await
}

#[tauri::command]
pub async fn project_icon_preview(core: Core<'_>, request: PreviewProjectIconRequest) -> Result<ProjectIcon, AppError> {
    logged("project_icon_preview", core.project_icon_preview(request)).await
}

#[tauri::command]
pub async fn project_icon_set_data(core: Core<'_>, request: SetProjectIconDataRequest) -> Result<Project, AppError> {
    logged("project_icon_set_data", core.project_icon_set_data(request)).await
}

#[tauri::command]
pub async fn project_icon_clear(core: Core<'_>, request: ProjectIconRequest) -> Result<Project, AppError> {
    logged("project_icon_clear", core.project_icon_clear(request)).await
}

#[tauri::command]
pub async fn connections_list(core: Core<'_>) -> Result<Vec<ConnectionProfile>, AppError> {
    logged("connections_list", core.connections_list()).await
}

#[tauri::command]
pub async fn connections_save(core: Core<'_>, request: SaveConnectionRequest) -> Result<ConnectionProfile, AppError> {
    logged("connections_save", core.connections_save(request)).await
}

#[tauri::command]
pub async fn connections_duplicate(
    core: Core<'_>,
    request: DuplicateConnectionRequest,
) -> Result<ConnectionProfile, AppError> {
    logged("connections_duplicate", core.connections_duplicate(request)).await
}

#[tauri::command]
pub async fn connections_delete(core: Core<'_>, request: DeleteConnectionRequest) -> Result<(), AppError> {
    logged("connections_delete", core.connections_delete(request)).await
}

#[tauri::command]
pub async fn connections_test(core: Core<'_>, request: TestConnectionRequest) -> Result<TestResult, AppError> {
    logged("connections_test", core.connections_test(request)).await
}

#[tauri::command]
pub async fn session_open(core: Core<'_>, request: SessionOpenRequest) -> Result<SessionInfo, AppError> {
    logged("session_open", core.session_open(request)).await
}

#[tauri::command]
pub async fn session_close(core: Core<'_>, request: SessionRequest) -> Result<(), AppError> {
    logged("session_close", core.session_close(request)).await
}

#[tauri::command]
pub async fn catalog_databases(core: Core<'_>, request: SessionRequest) -> Result<Vec<DatabaseInfo>, AppError> {
    logged("catalog_databases", core.catalog_databases(request)).await
}

#[tauri::command]
pub async fn catalog_schemas(core: Core<'_>, request: SessionRequest) -> Result<Vec<SchemaInfo>, AppError> {
    logged("catalog_schemas", core.catalog_schemas(request)).await
}

#[tauri::command]
pub async fn catalog_objects(core: Core<'_>, request: CatalogObjectsRequest) -> Result<Vec<ObjectInfo>, AppError> {
    logged("catalog_objects", core.catalog_objects(request)).await
}

#[tauri::command]
pub async fn catalog_details(core: Core<'_>, request: CatalogDetailsRequest) -> Result<ObjectDetails, AppError> {
    logged("catalog_details", core.catalog_details(request)).await
}

#[tauri::command]
pub async fn catalog_diagram(core: Core<'_>, request: CatalogObjectsRequest) -> Result<DiagramCatalog, AppError> {
    logged("catalog_diagram", core.catalog_diagram(request)).await
}

#[tauri::command]
pub async fn catalog_completion(core: Core<'_>, request: SessionRequest) -> Result<CompletionCatalog, AppError> {
    logged("catalog_completion", core.catalog_completion(request)).await
}

#[tauri::command]
pub async fn query_run(core: Core<'_>, request: QueryRunRequest) -> Result<QueryResult, AppError> {
    logged("query_run", core.query_run(request)).await
}

#[tauri::command]
pub async fn query_cancel(core: Core<'_>, request: QueryCancelRequest) -> Result<bool, AppError> {
    logged("query_cancel", core.query_cancel(request)).await
}

#[tauri::command]
pub async fn console_transaction(
    core: Core<'_>,
    request: ConsoleTransactionRequest,
) -> Result<TransactionStatus, AppError> {
    logged("console_transaction", core.console_transaction(request)).await
}

#[tauri::command]
pub async fn console_close(core: Core<'_>, request: ConsoleCloseRequest) -> Result<(), AppError> {
    logged("console_close", core.console_close(request)).await
}

#[tauri::command]
pub async fn edits_apply(core: Core<'_>, request: EditsApplyRequest) -> Result<EditsResult, AppError> {
    logged("edits_apply", core.edits_apply(request)).await
}

#[tauri::command]
pub async fn history_list(core: Core<'_>, request: HistoryListRequest) -> Result<Vec<HistoryEntry>, AppError> {
    logged("history_list", core.history_list(request)).await
}

#[tauri::command]
pub async fn history_clear(core: Core<'_>, request: HistoryClearRequest) -> Result<(), AppError> {
    logged("history_clear", core.history_clear(request)).await
}

#[tauri::command]
pub async fn workspace_load(core: Core<'_>) -> Result<serde_json::Value, AppError> {
    logged("workspace_load", core.workspace_load()).await
}

#[tauri::command]
pub async fn workspace_save(core: Core<'_>, request: WorkspaceSaveRequest) -> Result<(), AppError> {
    logged("workspace_save", core.workspace_save(request)).await
}

#[tauri::command]
pub async fn export_query(core: Core<'_>, request: ExportQueryRequest) -> Result<ExportResult, AppError> {
    logged("export_query", core.export_query(request)).await
}

#[tauri::command]
pub async fn file_write_text(core: Core<'_>, request: FileWriteTextRequest) -> Result<(), AppError> {
    logged("file_write_text", core.file_write_text(request)).await
}

#[tauri::command]
pub async fn cli_manage(core: Core<'_>, request: crate::cli_install::Request) -> Result<crate::cli_install::Status, AppError> {
    let dir = core.data_dir().to_owned();
    tokio::task::spawn_blocking(move || crate::cli_install::manage(&dir, request.action))
        .await.map_err(crate::error::join_error)?
}
