//! DataDan's Rust backend.
//!
//! - [`app::AppCore`] holds all logic and is independent of Tauri (tests drive it directly).
//! - [`commands`] are thin `#[tauri::command]` wrappers.
//! - [`driver`] is the engine boundary ([`driver::Driver`] / [`driver::Session`]);
//!   [`driver::postgres`] is the only engine today.
//! - [`model`] mirrors the IPC Schemas in `src/domain/*.ts`; [`error::AppError`] is every
//!   command's error.
//! - [`secrets`] (OS keychain), [`projects`] (with [`icons`]), [`profiles`], [`history`], [`workspace`] and [`export`]
//!   are the local stores and helpers.

pub use datadan_core::{driver, error, export, fsutil, model, profiles, projects, secrets};
pub mod app;
mod commands;
mod cli_install;
pub mod favicon;
pub mod history;
pub mod icons;
pub mod workspace;

use std::sync::Arc;

use tauri::Manager;

use crate::app::AppCore;
use crate::secrets::{KEYCHAIN_SERVICE, KeyringSecretStore};

/// Logs go to stderr: debug in debug builds, info in release (`RUST_LOG` overrides).
/// Only DataDan's own events are recorded; dependency `log` records (which can
/// include SQL text) are not captured.
fn init_tracing() {
    let level = if cfg!(debug_assertions) { "debug" } else { "info" };
    let filter = tracing_subscriber::EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new(format!("warn,datadan_lib={level},datadan_core={level}")));
    let _ = tracing_subscriber::fmt().with_writer(std::io::stderr).with_env_filter(filter).try_init();
}

/// The macOS menu bar. It keeps the standard App, Edit (so copy/paste work in
/// text fields), View and Window items, but leaves out "Close Window" (⌘W)
/// and every other accelerator the app uses itself (⌘W closes a tab, ⌘T opens
/// a console, ⌘N a connection, ⌘R refreshes, ⌘K searches, ⌘B toggles the
/// sidebar), so those keys reach the web view.
#[cfg(target_os = "macos")]
fn menu<R: tauri::Runtime>(handle: &tauri::AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    use tauri::menu::{AboutMetadata, Menu, PredefinedMenuItem, Submenu};
    let about = AboutMetadata { name: Some("DataDan".into()), ..AboutMetadata::default() };
    let app = Submenu::with_items(
        handle,
        "DataDan",
        true,
        &[
            &PredefinedMenuItem::about(handle, Some("About DataDan"), Some(about))?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::services(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::hide(handle, None)?,
            &PredefinedMenuItem::hide_others(handle, None)?,
            &PredefinedMenuItem::show_all(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::quit(handle, None)?,
        ],
    )?;
    let edit = Submenu::with_items(
        handle,
        "Edit",
        true,
        &[
            &PredefinedMenuItem::undo(handle, None)?,
            &PredefinedMenuItem::redo(handle, None)?,
            &PredefinedMenuItem::separator(handle)?,
            &PredefinedMenuItem::cut(handle, None)?,
            &PredefinedMenuItem::copy(handle, None)?,
            &PredefinedMenuItem::paste(handle, None)?,
            &PredefinedMenuItem::select_all(handle, None)?,
        ],
    )?;
    let view = Submenu::with_items(handle, "View", true, &[&PredefinedMenuItem::fullscreen(handle, None)?])?;
    let window = Submenu::with_items(
        handle,
        "Window",
        true,
        &[&PredefinedMenuItem::minimize(handle, None)?, &PredefinedMenuItem::maximize(handle, Some("Zoom"))?],
    )?;
    Menu::with_items(handle, &[&app, &edit, &view, &window])
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    init_tracing();
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu);
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        // Opens <a target="_blank"> links in the system browser.
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            tracing::info!("starting DataDan");
            app.manage(AppCore::new(data_dir, Arc::new(KeyringSecretStore::new(KEYCHAIN_SERVICE))));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::cli_manage,
            commands::projects_list,
            commands::projects_save,
            commands::projects_delete,
            commands::project_icon_set_file,
            commands::project_icon_set_url,
            commands::project_icon_clear,
            commands::project_icon_preview,
            commands::project_icon_set_data,
            commands::connections_list,
            commands::connections_save,
            commands::connections_duplicate,
            commands::connections_delete,
            commands::connections_test,
            commands::session_open,
            commands::session_close,
            commands::catalog_databases,
            commands::catalog_schemas,
            commands::catalog_objects,
            commands::catalog_details,
            commands::catalog_diagram,
            commands::catalog_completion,
            commands::query_run,
            commands::query_cancel,
            commands::console_transaction,
            commands::console_close,
            commands::edits_apply,
            commands::history_list,
            commands::history_clear,
            commands::workspace_load,
            commands::workspace_save,
            commands::export_query,
            commands::file_write_text,
        ])
        .run(tauri::generate_context!())
        .expect("error while running DataDan");
}
