//! Wire types: serde mirrors of the Effect Schemas in `src/domain/*.ts`
//! (`Project.ts`, `Connection.ts`, `Catalog.ts`, `Result.ts`) plus the request objects of
//! every command. Field names are camelCase, tagged unions use `_tag`, and
//! nullable fields serialise as `null` (never omitted).

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::secrets::Secret;

// ---------------------------------------------------------------------------
// Project.ts
// ---------------------------------------------------------------------------

/// The project every connection without one belongs to; created on first launch.
pub const DEFAULT_PROJECT_ID: &str = "default";
pub const DEFAULT_PROJECT_NAME: &str = "Default project";
/// The longest project name, in characters.
pub const PROJECT_NAME_MAX: usize = 64;

/// Where a project icon came from: `{"_tag":"File","fileName":…} | {"_tag":"Url","url":…}`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "_tag", rename_all_fields = "camelCase")]
pub enum ProjectIconSource {
    File { file_name: String },
    Url { url: String },
}

/// A project icon as the UI receives it: the stored image as a `data:` URL.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIcon {
    pub data_url: String,
    pub source: ProjectIconSource,
}

/// A named group of connections.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: String,
    pub name: String,
    pub icon: Option<ProjectIcon>,
    pub created_at: String,
    pub updated_at: String,
}

/// What the UI sends to create or rename a project.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInput {
    pub id: String,
    pub name: String,
}

impl ProjectInput {
    /// The trimmed name, checked for length; uniqueness is the store's check.
    pub fn validated_name(&self) -> Result<String, AppError> {
        if self.id.trim().is_empty() {
            return Err(AppError::invalid_input("The project has no id."));
        }
        let name = self.name.trim();
        if name.is_empty() {
            return Err(AppError::invalid_input("Enter a project name."));
        }
        if name.chars().count() > PROJECT_NAME_MAX {
            return Err(AppError::invalid_input(format!(
                "The project name is too long; use at most {PROJECT_NAME_MAX} characters."
            )));
        }
        Ok(name.to_owned())
    }
}

// ---------------------------------------------------------------------------
// Connection.ts
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Engine {
    Postgres,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SslMode {
    Disable,
    Prefer,
    Require,
    VerifyCa,
    VerifyFull,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ColorTag {
    Gray,
    Red,
    Orange,
    Yellow,
    Green,
    Teal,
    Blue,
    Purple,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SslSettings {
    pub mode: SslMode,
    /// A PEM file with the CA certificate(s) used by verify-ca / verify-full.
    pub ca_cert_path: Option<String>,
}

/// How DataDan reaches the server. Only `Direct` in v1.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "_tag")]
pub enum Transport {
    Direct,
}

/// Optional label and confirmation preferences for a connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Environment {
    pub label: String,
    pub confirm_sql: bool,
    pub confirm_edits: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfileInput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub environment: Option<Environment>,
    pub id: String,
    /// The project the connection belongs to. Required by the commands; the
    /// default (an empty string) only lets version 1 files on disk decode
    /// until the startup migration assigns one.
    #[serde(default)]
    pub project_id: String,
    pub engine: Engine,
    pub name: String,
    pub color: ColorTag,
    pub host: String,
    pub port: i64,
    pub database: String,
    pub user: String,
    pub ssl: SslSettings,
    pub connect_timeout_sec: i64,
    pub read_only: bool,
    pub transport: Transport,
}

impl ConnectionProfileInput {
    /// Checks what the UI should already have checked; the wire allows any int.
    pub fn validate(&self) -> Result<(), AppError> {
        if self.id.trim().is_empty() {
            return Err(AppError::invalid_input("The connection has no id."));
        }
        if self.host.trim().is_empty() {
            return Err(AppError::invalid_input("Enter a host name or address."));
        }
        if !(1..=65535).contains(&self.port) {
            return Err(AppError::invalid_input(format!(
                "Port {} is out of range; use a number from 1 to 65535.",
                self.port
            )));
        }
        if self.database.trim().is_empty() {
            return Err(AppError::invalid_input("Enter a database name."));
        }
        if self.user.trim().is_empty() {
            return Err(AppError::invalid_input("Enter a user name."));
        }
        if !(0..=3600).contains(&self.connect_timeout_sec) {
            return Err(AppError::invalid_input(
                "The connect timeout must be between 0 and 3600 seconds.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CliAccess {
    Catalog,
    ReadOnly,
    #[default]
    #[serde(other)]
    Disabled,
}

/// A saved profile as the backend returns it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionProfile {
    #[serde(default)]
    pub cli_access: CliAccess,
    #[serde(flatten)]
    pub profile: ConnectionProfileInput,
    /// Whether the keychain holds a password for this profile.
    pub has_password: bool,
    pub created_at: String,
    pub updated_at: String,
}

/// The password part of a save or a test:
/// `{"_tag":"Keep"} | {"_tag":"Set","value":"..."} | {"_tag":"Clear"}`.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "_tag")]
pub enum PasswordChange {
    Keep,
    Set { value: Secret },
    Clear,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult {
    pub server_version: String,
    pub latency_ms: f64,
    pub tls: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub session_id: String,
    pub connection_id: String,
    pub database: String,
    pub server_version: String,
    pub user: String,
    pub read_only: bool,
}

// ---------------------------------------------------------------------------
// Catalog.ts
// ---------------------------------------------------------------------------

/// How a value should be rendered and edited.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TypeCategory {
    Boolean,
    Integer,
    Float,
    Numeric,
    Money,
    Text,
    Uuid,
    Json,
    Xml,
    Bytea,
    Date,
    Time,
    Timestamp,
    Timestamptz,
    Interval,
    Array,
    Enum,
    Network,
    Geometric,
    Range,
    Bit,
    Other,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ObjectKind {
    Table,
    PartitionedTable,
    ForeignTable,
    View,
    MaterializedView,
    Function,
    Procedure,
    Sequence,
    Enum,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseInfo {
    pub name: String,
    pub size_bytes: Option<i64>,
    pub is_current: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SchemaInfo {
    pub name: String,
    pub owner: Option<String>,
    pub is_system: bool,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectInfo {
    pub schema: String,
    pub name: String,
    pub kind: ObjectKind,
    /// Identity arguments of a function or procedure; null otherwise.
    pub signature: Option<String>,
    pub row_estimate: Option<i64>,
    pub comment: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnForeignKey {
    pub constraint: String,
    pub schema: String,
    pub table: String,
    pub column: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ColumnInfo {
    pub name: String,
    pub position: i32,
    pub data_type: String,
    pub type_category: TypeCategory,
    pub nullable: bool,
    pub default: Option<String>,
    pub is_primary_key: bool,
    pub is_identity: bool,
    pub generated: Option<String>,
    pub comment: Option<String>,
    pub foreign_key: Option<ColumnForeignKey>,
    /// The labels of an enum column's type (or of the enum under its domain), in order.
    pub enum_values: Option<Vec<String>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexInfo {
    pub name: String,
    pub definition: String,
    pub columns: Vec<String>,
    pub is_unique: bool,
    pub is_primary: bool,
    pub method: String,
    pub size_bytes: Option<i64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ConstraintType {
    PrimaryKey,
    ForeignKey,
    Unique,
    Check,
    Exclusion,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ConstraintInfo {
    pub name: String,
    #[serde(rename = "type")]
    pub constraint_type: ConstraintType,
    pub definition: String,
    pub columns: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeignKeyInfo {
    pub name: String,
    pub schema: String,
    pub table: String,
    pub columns: Vec<String>,
    pub ref_schema: String,
    pub ref_table: String,
    pub ref_columns: Vec<String>,
    pub on_update: String,
    pub on_delete: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TriggerInfo {
    pub name: String,
    pub timing: String,
    pub events: Vec<String>,
    pub definition: String,
    pub enabled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ObjectDetails {
    pub schema: String,
    pub name: String,
    pub kind: ObjectKind,
    pub signature: Option<String>,
    pub owner: Option<String>,
    pub comment: Option<String>,
    pub row_estimate: Option<i64>,
    pub total_bytes: Option<i64>,
    pub table_bytes: Option<i64>,
    pub index_bytes: Option<i64>,
    pub columns: Vec<ColumnInfo>,
    pub primary_key: Vec<String>,
    pub indexes: Vec<IndexInfo>,
    pub constraints: Vec<ConstraintInfo>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
    pub referenced_by: Vec<ForeignKeyInfo>,
    pub triggers: Vec<TriggerInfo>,
    pub enum_values: Option<Vec<String>>,
    pub ddl: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionColumn {
    pub name: String,
    pub data_type: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionObject {
    pub name: String,
    pub kind: ObjectKind,
    pub columns: Vec<CompletionColumn>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionSchema {
    pub name: String,
    pub objects: Vec<CompletionObject>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompletionCatalog {
    pub default_schema: String,
    pub schemas: Vec<CompletionSchema>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagramTable {
    pub schema: String,
    pub name: String,
    pub kind: ObjectKind,
    pub columns: Vec<CompletionColumn>,
    pub primary_key: Vec<String>,
    pub accessible: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiagramCatalog {
    pub tables: Vec<DiagramTable>,
    pub foreign_keys: Vec<ForeignKeyInfo>,
}

// ---------------------------------------------------------------------------
// Result.ts
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultColumn {
    pub name: String,
    pub type_name: String,
    pub type_oid: u32,
    pub category: TypeCategory,
    /// The table the column comes from, when it is a plain table column.
    pub table_oid: Option<u32>,
    pub column_id: Option<i16>,
}

impl ResultColumn {
    /// A column whose type is unknown (multi-statement runs).
    pub fn untyped(name: impl Into<String>) -> Self {
        ResultColumn {
            name: name.into(),
            type_name: "unknown".to_owned(),
            type_oid: 0,
            category: TypeCategory::Other,
            table_oid: None,
            column_id: None,
        }
    }
}

/// A value in the engine's text format; `None` is SQL NULL.
pub type Cell = Option<String>;
pub type Row = Vec<Cell>;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub severity: String,
    pub code: String,
    pub message: String,
    pub detail: Option<String>,
    pub hint: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TransactionStatus {
    Idle,
    InTransaction,
    Failed,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub query_id: String,
    pub command_tag: String,
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Row>,
    pub has_more: bool,
    pub affected_rows: Option<u64>,
    pub duration_ms: f64,
    pub notices: Vec<Notice>,
    pub transaction_status: TransactionStatus,
}

/// Where a statement runs: the session's pool, or a console's own connection.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "_tag")]
pub enum QueryTarget {
    Pool,
    Console {
        #[serde(rename = "consoleId")]
        console_id: String,
    },
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    pub id: String,
    pub connection_id: String,
    pub database: String,
    pub sql: String,
    pub executed_at: String,
    pub duration_ms: Option<f64>,
    pub row_count: Option<u64>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditStatement {
    pub sql: String,
    /// The apply fails and rolls back unless exactly this many rows change; null skips the check.
    pub expected_rows: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EditsResult {
    pub affected_rows: Vec<u64>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Csv,
    Json,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub rows: u64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum TransactionAction {
    Commit,
    Rollback,
}

// ---------------------------------------------------------------------------
// Requests (one object named `request` per command)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveProjectRequest {
    pub project: ProjectInput,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteProjectRequest {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProjectIconFileRequest {
    pub project_id: String,
    /// An absolute path, chosen in the native file dialog.
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProjectIconUrlRequest {
    pub project_id: String,
    pub url: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectIconRequest {
    pub project_id: String,
}

/// Where to read an icon from: `{"_tag":"File","path":…} | {"_tag":"Url","url":…}`.
#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "_tag")]
pub enum IconInput {
    File { path: String },
    Url { url: String },
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewProjectIconRequest {
    pub input: IconInput,
}

/// Stores an icon `project_icon_preview` returned (its bytes are checked again).
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetProjectIconDataRequest {
    pub project_id: String,
    pub icon: ProjectIcon,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveConnectionRequest {
    #[serde(default)]
    pub cli_access: Option<CliAccess>,
    pub profile: ConnectionProfileInput,
    pub password: PasswordChange,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateConnectionRequest {
    pub id: String,
    pub new_id: String,
    pub name: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteConnectionRequest {
    pub id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestConnectionRequest {
    pub profile: ConnectionProfileInput,
    pub password: PasswordChange,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionOpenRequest {
    pub connection_id: String,
    pub database: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionRequest {
    pub session_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogObjectsRequest {
    pub session_id: String,
    pub schema: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogDetailsRequest {
    pub session_id: String,
    pub schema: String,
    pub name: String,
    pub kind: ObjectKind,
    pub signature: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryRunRequest {
    pub session_id: String,
    pub query_id: String,
    pub sql: String,
    pub max_rows: f64,
    pub timeout_ms: f64,
    pub target: QueryTarget,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryCancelRequest {
    pub query_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleTransactionRequest {
    pub session_id: String,
    pub console_id: String,
    pub action: TransactionAction,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ConsoleCloseRequest {
    pub session_id: String,
    pub console_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EditsApplyRequest {
    pub session_id: String,
    pub statements: Vec<EditStatement>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryListRequest {
    pub connection_id: String,
    pub search: Option<String>,
    pub limit: f64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoryClearRequest {
    pub connection_id: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSaveRequest {
    pub state: serde_json::Value,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportQueryRequest {
    pub session_id: String,
    pub sql: String,
    pub format: ExportFormat,
    pub path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileWriteTextRequest {
    pub path: String,
    pub content: String,
}

/// Converts a JSON number from the UI into a count, rejecting negatives,
/// fractions and non-finite values.
pub fn non_negative_int(value: f64, field: &str) -> Result<u64, AppError> {
    if value.is_finite() && value >= 0.0 && value.fract() == 0.0 && value <= 9.007_199_254_740_991e15 {
        Ok(value as u64)
    } else {
        Err(AppError::invalid_input(format!(
            "{field} must be a whole number of zero or more."
        )))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn input_json() -> serde_json::Value {
        json!({
            "id": "c1",
            "projectId": "default",
            "engine": "postgres",
            "name": "Local",
            "color": "teal",
            "host": "localhost",
            "port": 5432,
            "database": "postgres",
            "user": "postgres",
            "ssl": { "mode": "verify-ca", "caCertPath": null },
            "connectTimeoutSec": 10,
            "readOnly": false,
            "transport": { "_tag": "Direct" }
        })
    }

    #[test]
    fn profile_round_trips_with_flattened_input() {
        let input: ConnectionProfileInput = serde_json::from_value(input_json()).unwrap();
        assert_eq!(input.ssl.mode, SslMode::VerifyCa);
        let profile = ConnectionProfile {
            profile: input,
            cli_access: CliAccess::Disabled,
            has_password: true,
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        };
        let mut expected = input_json();
        expected["cliAccess"] = json!("disabled");
        expected["hasPassword"] = json!(true);
        expected["createdAt"] = json!("2026-01-01T00:00:00.000Z");
        expected["updatedAt"] = json!("2026-01-01T00:00:00.000Z");
        assert_eq!(serde_json::to_value(&profile).unwrap(), expected);
    }

    #[test]
    fn a_profile_without_a_project_decodes_with_an_empty_one() {
        let mut value = input_json();
        value.as_object_mut().unwrap().remove("projectId");
        let input: ConnectionProfileInput = serde_json::from_value(value).unwrap();
        assert_eq!(input.project_id, "");
    }

    #[test]
    fn project_wire_shape() {
        let project = Project {
            id: "p".into(),
            name: "Shop".into(),
            icon: Some(ProjectIcon {
                data_url: "data:image/png;base64,AA==".into(),
                source: ProjectIconSource::File { file_name: "shop.png".into() },
            }),
            created_at: "2026-01-01T00:00:00.000Z".into(),
            updated_at: "2026-01-01T00:00:00.000Z".into(),
        };
        assert_eq!(
            serde_json::to_value(&project).unwrap(),
            json!({
                "id": "p",
                "name": "Shop",
                "icon": {
                    "dataUrl": "data:image/png;base64,AA==",
                    "source": { "_tag": "File", "fileName": "shop.png" }
                },
                "createdAt": "2026-01-01T00:00:00.000Z",
                "updatedAt": "2026-01-01T00:00:00.000Z"
            })
        );
        assert_eq!(
            serde_json::to_value(ProjectIconSource::Url { url: "https://x.test/a.png".into() }).unwrap(),
            json!({ "_tag": "Url", "url": "https://x.test/a.png" })
        );
        let none = Project { icon: None, ..project };
        assert_eq!(serde_json::to_value(&none).unwrap()["icon"], json!(null));
    }

    #[test]
    fn project_names_are_trimmed_and_bounded() {
        let input = |name: &str| ProjectInput { id: "p".into(), name: name.into() };
        assert_eq!(input("  Shop ").validated_name().unwrap(), "Shop");
        assert!(input("   ").validated_name().is_err());
        assert!(input(&"é".repeat(64)).validated_name().is_ok());
        assert!(input(&"é".repeat(65)).validated_name().is_err());
        assert!(ProjectInput { id: " ".into(), name: "x".into() }.validated_name().is_err());
    }

    #[test]
    fn password_change_decodes_and_redacts() {
        let set: PasswordChange =
            serde_json::from_value(json!({"_tag": "Set", "value": "hunter2"})).unwrap();
        assert!(matches!(&set, PasswordChange::Set { value } if value.expose() == "hunter2"));
        assert!(!format!("{set:?}").contains("hunter2"));
        assert!(matches!(
            serde_json::from_value::<PasswordChange>(json!({"_tag": "Keep"})).unwrap(),
            PasswordChange::Keep
        ));
        assert!(matches!(
            serde_json::from_value::<PasswordChange>(json!({"_tag": "Clear"})).unwrap(),
            PasswordChange::Clear
        ));
    }

    #[test]
    fn query_target_and_kinds_match_the_schemas() {
        let pool: QueryTarget = serde_json::from_value(json!({"_tag": "Pool"})).unwrap();
        assert_eq!(pool, QueryTarget::Pool);
        let console: QueryTarget =
            serde_json::from_value(json!({"_tag": "Console", "consoleId": "k"})).unwrap();
        assert_eq!(console, QueryTarget::Console { console_id: "k".into() });
        assert_eq!(
            serde_json::to_value(ObjectKind::MaterializedView).unwrap(),
            json!("materializedView")
        );
        assert_eq!(
            serde_json::to_value(TransactionStatus::InTransaction).unwrap(),
            json!("inTransaction")
        );
        assert_eq!(serde_json::to_value(ConstraintType::PrimaryKey).unwrap(), json!("primaryKey"));
        assert_eq!(serde_json::to_value(TypeCategory::Timestamptz).unwrap(), json!("timestamptz"));
    }

    #[test]
    fn counts_reject_fractions_and_negatives() {
        assert_eq!(non_negative_int(1000.0, "maxRows").unwrap(), 1000);
        assert!(non_negative_int(-1.0, "maxRows").is_err());
        assert!(non_negative_int(1.5, "maxRows").is_err());
        assert!(non_negative_int(f64::NAN, "maxRows").is_err());
    }
}
