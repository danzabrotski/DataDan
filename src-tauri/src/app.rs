//! `AppCore`: everything the commands do, independent of Tauri so tests can
//! drive it directly. It owns the stores (projects, profiles, history,
//! workspace), the secret store, open sessions and in-flight query runs.

use std::collections::HashMap;
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};

use tokio::io::AsyncWriteExt;

use crate::driver::{ConnectParams, ObjectRef, RunControl, RunRequest, RunTarget, Session, driver_for};
use crate::error::{AppError, ErrorKind, join_error};
use crate::export::write_error;
use crate::fsutil::io_error;
use crate::history::HistoryStore;
use crate::favicon;
use crate::icons::{self, IconStore, PreparedIcon, StoredIcon};
use crate::model::*;
use crate::profiles::{ProfileStore, StoredProfile, now_rfc3339};
use crate::projects::{self, ProjectStore, StoredProject};
use crate::secrets::{Secret, SecretStore};
use crate::workspace::WorkspaceStore;

/// How long a timed-out run may take to stop after its cancel request.
const CANCEL_GRACE: Duration = Duration::from_secs(5);

/// (connection id, database).
type SessionKey = (String, String);

struct SessionEntry {
    info: SessionInfo,
    session: Arc<dyn Session>,
}

pub struct AppCore {
    data_dir: PathBuf,
    secrets: Arc<dyn SecretStore>,
    projects: ProjectStore,
    /// Serialises `projects_delete`, so two deletes can't both pass the
    /// "not the last project" check.
    deleting_project: tokio::sync::Mutex<()>,
    icons: IconStore,
    profiles: ProfileStore,
    history: Arc<HistoryStore>,
    workspace: WorkspaceStore,
    sessions: RwLock<HashMap<String, Arc<SessionEntry>>>,
    /// Serialises `session_open` per (connection, database).
    opening: Mutex<HashMap<SessionKey, Arc<tokio::sync::Mutex<()>>>>,
    /// Bumped when a profile is saved or deleted, so an open racing with it is discarded.
    generations: Mutex<HashMap<String, u64>>,
    runs: Mutex<HashMap<String, Arc<RunControl>>>,
}

/// Removes a run from the registry when `query_run` finishes or is dropped.
struct RunRegistration<'a> {
    runs: &'a Mutex<HashMap<String, Arc<RunControl>>>,
    query_id: String,
}

impl Drop for RunRegistration<'_> {
    fn drop(&mut self) {
        self.runs.lock().unwrap().remove(&self.query_id);
    }
}

fn connect_params(profile: &ConnectionProfileInput, database: String, password: Option<Secret>) -> ConnectParams {
    ConnectParams {
        host: profile.host.clone(),
        port: u16::try_from(profile.port).unwrap_or(5432),
        database,
        user: profile.user.clone(),
        password,
        ssl: profile.ssl.clone(),
        connect_timeout: u64::try_from(profile.connect_timeout_sec)
            .ok()
            .filter(|s| *s > 0)
            .map(Duration::from_secs),
        read_only: profile.read_only,
    }
}

fn absolute_path(path: &str) -> Result<PathBuf, AppError> {
    let path = PathBuf::from(path);
    if path.as_os_str().is_empty() || !path.is_absolute() {
        return Err(AppError::invalid_input("Choose where to save the file."));
    }
    Ok(path)
}

async fn with_timeout<F>(run: F, control: &RunControl, timeout_ms: u64) -> Result<QueryResult, AppError>
where
    F: Future<Output = Result<QueryResult, AppError>>,
{
    if timeout_ms == 0 {
        return run.await;
    }
    tokio::pin!(run);
    tokio::select! {
        result = &mut run => result,
        _ = tokio::time::sleep(Duration::from_millis(timeout_ms)) => {
            control.mark_timed_out();
            control.cancel().await;
            match tokio::time::timeout(CANCEL_GRACE, &mut run).await {
                Ok(result) => result,
                Err(_) => Err(AppError::timed_out()),
            }
        }
    }
}

impl AppCore {
    /// Builds the core and runs the startup migration ([`projects::migrate`])
    /// before any command can be served. A failed migration is logged; the
    /// commands that read the damaged file then report it.
    pub fn new(data_dir: PathBuf, secrets: Arc<dyn SecretStore>) -> Self {
        let projects = ProjectStore::new(&data_dir);
        let profiles = ProfileStore::new(&data_dir);
        match projects::migrate(&profiles, &projects) {
            Ok(report) if report != projects::Migration::default() => tracing::info!(
                created_default = report.created_default,
                assigned = report.assigned,
                upgraded_v1 = report.upgraded_v1,
                "migrated connections into projects"
            ),
            Ok(_) => {}
            Err(err) => tracing::warn!(kind = ?err.kind, "couldn't migrate connections into projects"),
        }
        AppCore {
            projects,
            deleting_project: tokio::sync::Mutex::new(()),
            icons: IconStore::new(&data_dir),
            profiles,
            history: Arc::new(HistoryStore::new(&data_dir)),
            workspace: WorkspaceStore::new(&data_dir),
            data_dir,
            secrets,
            sessions: RwLock::new(HashMap::new()),
            opening: Mutex::new(HashMap::new()),
            generations: Mutex::new(HashMap::new()),
            runs: Mutex::new(HashMap::new()),
        }
    }

    pub fn data_dir(&self) -> &Path {
        &self.data_dir
    }

    /// Where a connection's history lives (for tests and diagnostics).
    pub fn history_path(&self, connection_id: &str) -> PathBuf {
        self.history.path(connection_id)
    }

    // -- secrets (the keychain blocks, so it runs off the async threads) ----

    async fn secret_get(&self, id: &str) -> Result<Option<Secret>, AppError> {
        let (store, id) = (self.secrets.clone(), id.to_owned());
        tokio::task::spawn_blocking(move || store.get(&id)).await.map_err(join_error)?
    }

    async fn secret_set(&self, id: &str, secret: Secret) -> Result<(), AppError> {
        let (store, id) = (self.secrets.clone(), id.to_owned());
        tokio::task::spawn_blocking(move || store.set(&id, &secret)).await.map_err(join_error)?
    }

    async fn secret_delete(&self, id: &str) -> Result<(), AppError> {
        let (store, id) = (self.secrets.clone(), id.to_owned());
        tokio::task::spawn_blocking(move || store.delete(&id)).await.map_err(join_error)?
    }

    /// Whether the keychain holds a password; a keychain failure reads as "no".
    async fn has_password(&self, id: &str) -> bool {
        match self.secret_get(id).await {
            Ok(secret) => secret.is_some(),
            Err(err) => {
                tracing::warn!(kind = ?err.kind, "couldn't read the keychain while listing connections");
                false
            }
        }
    }

    fn with_password(stored: StoredProfile, has_password: bool) -> ConnectionProfile {
        ConnectionProfile {
            profile: stored.profile,
            has_password,
            created_at: stored.created_at,
            updated_at: stored.updated_at,
        }
    }

    fn generation(&self, connection_id: &str) -> u64 {
        self.generations.lock().unwrap().get(connection_id).copied().unwrap_or(0)
    }

    /// Closes every session of a connection (pools and consoles).
    async fn close_sessions_for(&self, connection_id: &str) {
        *self.generations.lock().unwrap().entry(connection_id.to_owned()).or_default() += 1;
        let closing: Vec<Arc<SessionEntry>> = {
            let mut sessions = self.sessions.write().unwrap();
            let ids: Vec<String> = sessions
                .iter()
                .filter(|(_, e)| e.info.connection_id == connection_id)
                .map(|(id, _)| id.clone())
                .collect();
            ids.iter().filter_map(|id| sessions.remove(id)).collect()
        };
        for entry in closing {
            entry.session.close().await;
        }
    }

    fn profile(&self, id: &str) -> Result<StoredProfile, AppError> {
        self.profiles.get(id)?.ok_or_else(|| {
            AppError::invalid_input("This connection doesn't exist any more. It may have been deleted.")
        })
    }

    /// Checks that a connection names an existing project.
    fn check_project(&self, profile: &ConnectionProfileInput) -> Result<(), AppError> {
        if profile.project_id.trim().is_empty() {
            return Err(AppError::invalid_input("Choose a project for the connection."));
        }
        if !self.projects.exists(&profile.project_id)? {
            return Err(AppError::invalid_input("This connection's project doesn't exist any more.")
                .with_hint("Choose another project for the connection."));
        }
        Ok(())
    }

    fn session(&self, session_id: &str) -> Result<Arc<SessionEntry>, AppError> {
        self.sessions.read().unwrap().get(session_id).cloned().ok_or_else(AppError::not_connected)
    }

    // -- projects ------------------------------------------------------------

    fn project_out(&self, stored: &StoredProject) -> Project {
        stored.to_project(&self.icons)
    }

    pub async fn projects_list(&self) -> Result<Vec<Project>, AppError> {
        Ok(self.projects.list()?.iter().map(|p| self.project_out(p)).collect())
    }

    /// Creates or renames a project.
    pub async fn projects_save(&self, request: SaveProjectRequest) -> Result<Project, AppError> {
        Ok(self.project_out(&self.projects.save(&request.project)?))
    }

    fn require_project(&self, id: &str) -> Result<(), AppError> {
        if self.projects.exists(id)? { Ok(()) } else { Err(projects::missing_project()) }
    }

    /// Stores a checked icon and records it; the icon it replaces is removed.
    fn store_icon(&self, project_id: &str, icon: &PreparedIcon, source: ProjectIconSource) -> Result<Project, AppError> {
        let file = self.icons.write(project_id, icon)?;
        match self.projects.set_icon(project_id, Some(StoredIcon { file: file.clone(), source })) {
            Ok((stored, previous)) => {
                if let Some(previous) = previous.filter(|p| p.file != file) {
                    let _ = self.icons.remove(&previous.file);
                }
                Ok(self.project_out(&stored))
            }
            Err(err) => {
                // The project was deleted meanwhile: its icon goes too.
                if err.kind == ErrorKind::InvalidInput {
                    let _ = self.icons.remove(&file);
                }
                Err(err)
            }
        }
    }

    async fn prepare_icon(bytes: Vec<u8>) -> Result<PreparedIcon, AppError> {
        tokio::task::spawn_blocking(move || icons::prepare(&bytes)).await.map_err(join_error)?
    }

    /// Reads and checks an icon from a file, or from an address (an image, or
    /// the icon of the web page there).
    async fn load_icon(input: IconInput) -> Result<(PreparedIcon, ProjectIconSource), AppError> {
        match input {
            IconInput::File { path } => {
                let path = PathBuf::from(path);
                let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let bytes = tokio::task::spawn_blocking(move || icons::read_file(&path)).await.map_err(join_error)??;
                Ok((Self::prepare_icon(bytes).await?, ProjectIconSource::File { file_name }))
            }
            IconInput::Url { url } => {
                let url = icons::parse_url(&url)?;
                let limits = icons::FetchLimits::default();
                let fetched = icons::fetch(&url, limits).await?;
                let icon = if fetched.is_html() {
                    favicon::icon_for_page(&fetched, limits).await?
                } else {
                    Self::prepare_icon(fetched.bytes).await?
                };
                Ok((icon, ProjectIconSource::Url { url: url.to_string() }))
            }
        }
    }

    /// Sets a project's icon from an image file. A failed set leaves the previous icon.
    pub async fn project_icon_set_file(&self, request: SetProjectIconFileRequest) -> Result<Project, AppError> {
        self.require_project(&request.project_id)?;
        let (icon, source) = Self::load_icon(IconInput::File { path: request.path }).await?;
        self.store_icon(&request.project_id, &icon, source)
    }

    /// Sets a project's icon from an image address, or from the icon of the
    /// web page at that address. A failed set leaves the previous icon.
    pub async fn project_icon_set_url(&self, request: SetProjectIconUrlRequest) -> Result<Project, AppError> {
        self.require_project(&request.project_id)?;
        let (icon, source) = Self::load_icon(IconInput::Url { url: request.url }).await?;
        self.store_icon(&request.project_id, &icon, source)
    }

    /// Reads and checks an icon without storing it, for a project that
    /// doesn't exist yet: the editor shows it, then stores it with
    /// `project_icon_set_data` once the project is created.
    pub async fn project_icon_preview(&self, request: PreviewProjectIconRequest) -> Result<ProjectIcon, AppError> {
        let (icon, source) = Self::load_icon(request.input).await?;
        Ok(ProjectIcon { data_url: icon.data_url(), source })
    }

    /// Stores a previewed icon. Its bytes are checked again, like any icon's.
    pub async fn project_icon_set_data(&self, request: SetProjectIconDataRequest) -> Result<Project, AppError> {
        self.require_project(&request.project_id)?;
        let bytes = icons::decode_data_url(&request.icon.data_url)?;
        let icon = Self::prepare_icon(bytes).await?;
        self.store_icon(&request.project_id, &icon, request.icon.source)
    }

    pub async fn project_icon_clear(&self, request: ProjectIconRequest) -> Result<Project, AppError> {
        let (stored, previous) = self.projects.set_icon(&request.project_id, None)?;
        if let Some(previous) = previous {
            self.icons.remove(&previous.file)?;
        }
        Ok(self.project_out(&stored))
    }

    /// Deletes a project with its connections (their sessions, passwords and
    /// history first), then the project itself. The last project can't be
    /// deleted. Connections go first, so a crash part-way never leaves a
    /// connection in a missing project; the startup repair covers the rest.
    pub async fn projects_delete(&self, request: DeleteProjectRequest) -> Result<(), AppError> {
        let _deleting = self.deleting_project.lock().await;
        if !self.projects.check_removable(&request.id)? {
            return Ok(());
        }
        let icon = self.projects.get(&request.id)?.and_then(|p| p.icon);
        for stored in self.profiles.in_project(&request.id)? {
            self.connections_delete(DeleteConnectionRequest { id: stored.profile.id }).await?;
        }
        self.projects.remove(&request.id)?;
        if let Some(icon) = icon {
            self.icons.remove(&icon.file)?;
        }
        Ok(())
    }

    // -- connections ---------------------------------------------------------

    pub async fn connections_list(&self) -> Result<Vec<ConnectionProfile>, AppError> {
        let mut out = Vec::new();
        for stored in self.profiles.list()? {
            let has_password = self.has_password(&stored.profile.id).await;
            out.push(Self::with_password(stored, has_password));
        }
        Ok(out)
    }

    /// Saves a profile and applies the password change; open sessions of the
    /// connection are closed so the next `session_open` uses the new settings.
    pub async fn connections_save(&self, request: SaveConnectionRequest) -> Result<ConnectionProfile, AppError> {
        request.profile.validate()?;
        self.check_project(&request.profile)?;
        let id = request.profile.id.clone();
        let has_password = match request.password {
            PasswordChange::Set { value } => {
                self.secret_set(&id, value).await?;
                Some(true)
            }
            PasswordChange::Clear => {
                self.secret_delete(&id).await?;
                Some(false)
            }
            PasswordChange::Keep => None,
        };
        let stored = self.profiles.upsert(request.profile)?;
        self.close_sessions_for(&id).await;
        let has_password = match has_password {
            Some(known) => known,
            None => self.has_password(&id).await,
        };
        Ok(Self::with_password(stored, has_password))
    }

    pub async fn connections_duplicate(&self, request: DuplicateConnectionRequest) -> Result<ConnectionProfile, AppError> {
        if request.new_id.trim().is_empty() {
            return Err(AppError::invalid_input("The copy needs an id."));
        }
        if self.profiles.get(&request.new_id)?.is_some() {
            return Err(AppError::invalid_input(format!("A connection with id {} already exists.", request.new_id)));
        }
        let source = self.profile(&request.id)?;
        // The copy stays in the source's project.
        let mut profile = source.profile;
        self.check_project(&profile)?;
        profile.id = request.new_id.clone();
        profile.name = request.name;
        let secret = self.secret_get(&request.id).await?;
        let has_password = secret.is_some();
        if let Some(secret) = secret {
            self.secret_set(&request.new_id, secret).await?;
        }
        match self.profiles.insert_new(profile) {
            Ok(stored) => Ok(Self::with_password(stored, has_password)),
            Err(err) => {
                if has_password {
                    let _ = self.secret_delete(&request.new_id).await;
                }
                Err(err)
            }
        }
    }

    /// Removes the profile, its keychain entry, its history and its sessions.
    pub async fn connections_delete(&self, request: DeleteConnectionRequest) -> Result<(), AppError> {
        self.close_sessions_for(&request.id).await;
        self.secret_delete(&request.id).await?;
        self.profiles.remove(&request.id)?;
        let (history, id) = (self.history.clone(), request.id.clone());
        tokio::task::spawn_blocking(move || history.clear(&id)).await.map_err(join_error)??;
        Ok(())
    }

    pub async fn connections_test(&self, request: TestConnectionRequest) -> Result<TestResult, AppError> {
        request.profile.validate()?;
        self.check_project(&request.profile)?;
        let password = match request.password {
            PasswordChange::Set { value } => Some(value),
            PasswordChange::Clear => None,
            PasswordChange::Keep => self.secret_get(&request.profile.id).await?,
        };
        let params = connect_params(&request.profile, request.profile.database.clone(), password);
        driver_for(request.profile.engine).test(&params).await
    }

    // -- sessions ------------------------------------------------------------

    /// Opens (or returns the already open) session for a connection and database.
    pub async fn session_open(&self, request: SessionOpenRequest) -> Result<SessionInfo, AppError> {
        let connection_id = request.connection_id;
        let requested = request.database.filter(|d| !d.trim().is_empty());
        for _attempt in 0..3 {
            let generation = self.generation(&connection_id);
            let stored = self.profile(&connection_id)?;
            let database = requested.clone().unwrap_or_else(|| stored.profile.database.clone());
            let key = (connection_id.clone(), database.clone());
            let lock = self.opening.lock().unwrap().entry(key.clone()).or_default().clone();
            let _opening = lock.lock().await;
            let existing = self
                .sessions
                .read()
                .unwrap()
                .values()
                .find(|e| e.info.connection_id == connection_id && e.info.database == database)
                .map(|e| e.info.clone());
            if let Some(info) = existing {
                return Ok(info);
            }
            let password = self.secret_get(&connection_id).await?;
            let params = connect_params(&stored.profile, database.clone(), password);
            let session = driver_for(stored.profile.engine).open(params).await?;
            let meta = session.meta().clone();
            let info = SessionInfo {
                session_id: uuid::Uuid::new_v4().to_string(),
                connection_id: connection_id.clone(),
                database,
                server_version: meta.server_version,
                user: meta.user,
                read_only: meta.read_only,
            };
            {
                let mut sessions = self.sessions.write().unwrap();
                if self.generation(&connection_id) == generation {
                    sessions.insert(info.session_id.clone(), Arc::new(SessionEntry { info: info.clone(), session }));
                    return Ok(info);
                }
            }
            // The profile changed while connecting: discard and reconnect with the new settings.
            session.close().await;
        }
        Err(AppError::new(ErrorKind::NotConnected, "The connection settings kept changing while connecting.")
            .with_hint("Try again."))
    }

    pub async fn session_close(&self, request: SessionRequest) -> Result<(), AppError> {
        let entry = self.sessions.write().unwrap().remove(&request.session_id);
        if let Some(entry) = entry {
            entry.session.close().await;
        }
        Ok(())
    }

    // -- catalog -------------------------------------------------------------

    pub async fn catalog_databases(&self, request: SessionRequest) -> Result<Vec<DatabaseInfo>, AppError> {
        self.session(&request.session_id)?.session.databases().await
    }

    pub async fn catalog_schemas(&self, request: SessionRequest) -> Result<Vec<SchemaInfo>, AppError> {
        self.session(&request.session_id)?.session.schemas().await
    }

    pub async fn catalog_objects(&self, request: CatalogObjectsRequest) -> Result<Vec<ObjectInfo>, AppError> {
        self.session(&request.session_id)?.session.objects(&request.schema).await
    }

    pub async fn catalog_details(&self, request: CatalogDetailsRequest) -> Result<ObjectDetails, AppError> {
        let object = ObjectRef {
            schema: request.schema,
            name: request.name,
            kind: request.kind,
            signature: request.signature,
        };
        self.session(&request.session_id)?.session.details(&object).await
    }

    pub async fn catalog_completion(&self, request: SessionRequest) -> Result<CompletionCatalog, AppError> {
        self.session(&request.session_id)?.session.completion().await
    }

    // -- queries -------------------------------------------------------------

    /// Runs a statement with cancellation and an optional time limit; console
    /// runs are recorded in the connection's history.
    pub async fn query_run(&self, request: QueryRunRequest) -> Result<QueryResult, AppError> {
        let max_rows = non_negative_int(request.max_rows, "maxRows")?;
        let timeout_ms = non_negative_int(request.timeout_ms, "timeoutMs")?;
        let entry = self.session(&request.session_id)?;
        let control = RunControl::new();
        {
            let mut runs = self.runs.lock().unwrap();
            if runs.contains_key(&request.query_id) {
                return Err(AppError::invalid_input("A query with this id is already running."));
            }
            runs.insert(request.query_id.clone(), control.clone());
        }
        let _registration = RunRegistration { runs: &self.runs, query_id: request.query_id.clone() };
        let (target, is_console) = match request.target {
            QueryTarget::Pool => (RunTarget::Pool, false),
            QueryTarget::Console { console_id } => (RunTarget::Console(console_id), true),
        };
        let run = RunRequest { query_id: request.query_id.clone(), sql: request.sql.clone(), max_rows, target };
        let started = Instant::now();
        let result = with_timeout(entry.session.run(run, control.clone()), &control, timeout_ms)
            .await
            .map_err(|err| {
                if err.kind == ErrorKind::Cancelled && control.timed_out() {
                    AppError { code: err.code, ..AppError::timed_out() }
                } else {
                    err
                }
            });
        if is_console {
            let history_entry = HistoryEntry {
                id: uuid::Uuid::new_v4().to_string(),
                connection_id: entry.info.connection_id.clone(),
                database: entry.info.database.clone(),
                sql: request.sql,
                executed_at: now_rfc3339(),
                duration_ms: Some(match &result {
                    Ok(r) => r.duration_ms,
                    Err(_) => (started.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0,
                }),
                row_count: result.as_ref().ok().map(|r| r.affected_rows.unwrap_or(r.rows.len() as u64)),
                error: result.as_ref().err().map(|e| e.message.clone()),
            };
            let history = self.history.clone();
            match tokio::task::spawn_blocking(move || history.record(history_entry)).await {
                Ok(Ok(())) => {}
                Ok(Err(err)) => tracing::warn!(kind = ?err.kind, "couldn't record query history"),
                Err(err) => tracing::warn!(error = %err, "history task failed"),
            }
        }
        result
    }

    /// Cancels a running query; returns whether one was found.
    pub async fn query_cancel(&self, request: QueryCancelRequest) -> Result<bool, AppError> {
        let control = self.runs.lock().unwrap().get(&request.query_id).cloned();
        match control {
            Some(control) => {
                control.cancel().await;
                Ok(true)
            }
            None => Ok(false),
        }
    }

    pub async fn console_transaction(&self, request: ConsoleTransactionRequest) -> Result<TransactionStatus, AppError> {
        self.session(&request.session_id)?
            .session
            .console_transaction(&request.console_id, request.action)
            .await
    }

    pub async fn console_close(&self, request: ConsoleCloseRequest) -> Result<(), AppError> {
        let entry = self.sessions.read().unwrap().get(&request.session_id).cloned();
        match entry {
            Some(entry) => entry.session.console_close(&request.console_id).await,
            None => Ok(()),
        }
    }

    pub async fn edits_apply(&self, request: EditsApplyRequest) -> Result<EditsResult, AppError> {
        let entry = self.session(&request.session_id)?;
        if entry.info.read_only {
            return Err(AppError::read_only("This connection is read-only, so edits can't be saved.")
                .with_hint("Edit the connection and turn off read-only mode to make changes."));
        }
        let affected_rows = entry.session.apply_edits(&request.statements).await?;
        Ok(EditsResult { affected_rows })
    }

    // -- history & workspace ---------------------------------------------------

    pub async fn history_list(&self, request: HistoryListRequest) -> Result<Vec<HistoryEntry>, AppError> {
        let limit = usize::try_from(non_negative_int(request.limit, "limit")?).unwrap_or(usize::MAX);
        let history = self.history.clone();
        tokio::task::spawn_blocking(move || history.list(&request.connection_id, request.search.as_deref(), limit))
            .await
            .map_err(join_error)?
    }

    pub async fn history_clear(&self, request: HistoryClearRequest) -> Result<(), AppError> {
        let history = self.history.clone();
        tokio::task::spawn_blocking(move || history.clear(&request.connection_id)).await.map_err(join_error)?
    }

    pub async fn workspace_load(&self) -> Result<serde_json::Value, AppError> {
        Ok(self.workspace.load())
    }

    pub async fn workspace_save(&self, request: WorkspaceSaveRequest) -> Result<(), AppError> {
        self.workspace.save(&request.state)
    }

    // -- files ---------------------------------------------------------------

    /// Streams a query result to a CSV or JSON file; a failed export leaves no file.
    pub async fn export_query(&self, request: ExportQueryRequest) -> Result<ExportResult, AppError> {
        let entry = self.session(&request.session_id)?;
        let path = absolute_path(&request.path)?;
        let file = tokio::fs::File::create(&path).await.map_err(|e| io_error("create", &path, &e))?;
        let mut writer = tokio::io::BufWriter::with_capacity(256 * 1024, file);
        let result = match entry.session.export(&request.sql, request.format, &mut writer).await {
            Ok(rows) => match writer.flush().await {
                Ok(()) => Ok(rows),
                Err(e) => Err(write_error(e)),
            },
            Err(err) => Err(err),
        };
        drop(writer);
        match result {
            Ok(rows) => Ok(ExportResult { rows }),
            Err(err) => {
                let _ = tokio::fs::remove_file(&path).await;
                Err(err)
            }
        }
    }

    pub async fn file_write_text(&self, request: FileWriteTextRequest) -> Result<(), AppError> {
        let path = absolute_path(&request.path)?;
        tokio::fs::write(&path, request.content.as_bytes()).await.map_err(|e| io_error("write", &path, &e))
    }

}
