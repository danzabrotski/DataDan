//! One short-lived session per CLI invocation. Dashboard callers use the
//! Session operation directly with their own authorization.
use crate::access::{Selector, Snapshot, recheck};
use crate::driver::{Driver, ObjectRef, RunControl, connect_params, driver_for};
use crate::error::{AppError, AppResult, join_error};
use crate::model::{Engine, ObjectDetails, ObjectInfo, ResultColumn, Row, SchemaInfo};
use crate::secrets::SecretStore;
use std::{path::Path, sync::Arc, time::Duration};
use tokio::time::{Instant, timeout};

pub const MAX_INPUT: usize = 1_048_576;
pub const MAX_BYTES: usize = 8_388_608;
pub const MAX_ROWS: usize = 10000;

pub struct ReadOnlyQuery {
    pub sql: String,
    pub params: Vec<Option<String>>,
    pub max_rows: usize,
    pub max_bytes: usize,
    pub deadline: Instant,
}

pub struct Rows {
    pub columns: Vec<ResultColumn>,
    pub rows: Vec<Row>,
    pub truncated: bool,
}

pub enum Catalog {
    Schemas,
    Objects(String),
    Details(ObjectRef),
}
pub enum Operation {
    Catalog(Catalog),
    Query(ReadOnlyQuery),
}
pub enum Response {
    Schemas(Vec<SchemaInfo>),
    Objects(Vec<ObjectInfo>),
    Details(Box<ObjectDetails>),
    Query(Rows),
}

pub async fn execute(
    dir: &Path,
    secrets: Arc<dyn SecretStore>,
    selector: &Selector,
    operation: Operation,
    control: Arc<RunControl>,
    deadline: Instant,
) -> AppResult<Response> {
    execute_with(dir, secrets, selector, operation, control, deadline, driver_for).await
}

async fn execute_with(
    dir: &Path,
    secrets: Arc<dyn SecretStore>,
    selector: &Selector,
    operation: Operation,
    control: Arc<RunControl>,
    deadline: Instant,
    driver: impl FnOnce(Engine) -> Arc<dyn Driver>,
) -> AppResult<Response> {
    let sql = matches!(operation, Operation::Query(_));
    let snapshot = Snapshot::load(dir)?;
    let saved = snapshot.resolve(selector, sql)?;
    let driver = driver(saved.profile.engine);
    if let Operation::Query(q) = &operation {
        driver.validate_read_only(q)?;
    }
    let id = saved.profile.id.clone();
    let secret = tokio::task::spawn_blocking(move || secrets.get(&id))
        .await
        .map_err(join_error)??;
    let check = || {
        let profile = recheck(dir, selector, sql, saved)?;
        if control.is_cancelled() {
            return Err(AppError::cancelled());
        }
        if Instant::now() >= deadline {
            return Err(AppError::timed_out());
        }
        Ok(profile)
    };
    let profile = check()?;
    let mut params = connect_params(profile, profile.database.clone(), secret);
    params.read_only = true;
    let limit = Duration::from_secs(10);
    let connect_limit = params.connect_timeout.unwrap_or(limit).min(limit);
    params.connect_timeout = Some(connect_limit);
    let session = timeout(connect_limit, driver.open(params))
        .await
        .map_err(|_| AppError::timed_out())??;
    let result = async {
        let profile = check()?;
        if session.meta().database != profile.database {
            return Err(AppError::read_only("Unexpected database."));
        }
        match operation {
            Operation::Query(q) => session.query_read_only(q, control.clone()).await.map(Response::Query),
            Operation::Catalog(c) => session.catalog_read_only(c, control.clone(), deadline).await,
        }
    }
    .await;
    session.close().await;
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        driver::{ConnectParams, Session},
        model::{CliAccess, ProjectInput, TestResult},
        profiles::{ProfileStore, tests::input},
        projects::{ProjectStore, migrate},
        secrets::Secret,
    };
    use std::sync::atomic::{AtomicUsize, Ordering};

    struct Lookup<F>(AtomicUsize, F);
    impl<F: Fn() + Send + Sync> SecretStore for Lookup<F> {
        fn get(&self, _: &str) -> AppResult<Option<Secret>> {
            self.0.fetch_add(1, Ordering::Relaxed);
            (self.1)();
            Ok(Some(Secret::new("test")))
        }
        fn set(&self, _: &str, _: &Secret) -> AppResult<()> {
            panic!("CLI wrote a password")
        }
        fn delete(&self, _: &str) -> AppResult<()> {
            panic!("CLI deleted a password")
        }
    }

    #[derive(Default)]
    struct RecordingDriver(AtomicUsize);
    #[async_trait::async_trait]
    impl Driver for RecordingDriver {
        fn validate_read_only(&self, _: &ReadOnlyQuery) -> AppResult<()> {
            panic!("unexpected SQL")
        }
        async fn test(&self, _: &ConnectParams) -> AppResult<TestResult> {
            panic!("unexpected connection probe")
        }
        async fn open(&self, _: ConnectParams) -> AppResult<Arc<dyn Session>> {
            self.0.fetch_add(1, Ordering::Relaxed);
            Err(AppError::not_connected())
        }
    }

    #[tokio::test]
    async fn stale_targets_are_rejected_after_keychain_lookup() {
        for change in [
            "disabled",
            "move",
            "endpoint",
            "delete",
            "revoke",
            "database",
            "environment",
            "tls",
            "user",
            "changed_and_reapproved",
        ] {
            let tmp = tempfile::tempdir().unwrap();
            let dir = tmp.path();
            let projects = ProjectStore::new(dir);
            let profiles = ProfileStore::new(dir);
            migrate(&profiles, &projects).unwrap();
            projects
                .save(&ProjectInput {
                    id: "another".into(),
                    name: "Other".into(),
                })
                .unwrap();
            let access = if change == "disabled" {
                CliAccess::Disabled
            } else {
                CliAccess::Catalog
            };
            profiles.save(input("one"), Some(access)).unwrap();
            let driver = Arc::new(RecordingDriver::default());
            let lookup = Arc::new(Lookup(AtomicUsize::new(0), move || {
                let mut p = input("one");
                let mut access = CliAccess::Catalog;
                match change {
                    "move" => p.project_id = "another".into(),
                    "endpoint" | "changed_and_reapproved" => p.host = "other".into(),
                    "database" => p.database = "other".into(),
                    "tls" => p.ssl.mode = crate::model::SslMode::Disable,
                    "user" => p.user = "other".into(),
                    "environment" => {
                        p.environment = Some(crate::model::Environment {
                            label: "Production".into(),
                            confirm_sql: true,
                            confirm_edits: true,
                        })
                    }
                    "delete" => {
                        profiles.remove("one").unwrap();
                        return;
                    }
                    "revoke" => access = CliAccess::Disabled,
                    _ => panic!("denied command reached keychain"),
                }
                let saved = profiles.save(p.clone(), Some(access)).unwrap();
                assert_eq!(saved.cli_access(), CliAccess::Disabled);
                if change == "changed_and_reapproved" {
                    profiles.save(p, Some(access)).unwrap();
                }
            }));
            let selector = Selector {
                connection: "one".into(),
                ..Default::default()
            };
            let snapshot = Snapshot::load(dir).unwrap();
            let _ = snapshot.connections(None).unwrap();
            assert_eq!(lookup.0.load(Ordering::Relaxed), 0);
            let outcome = execute_with(
                dir,
                lookup.clone(),
                &selector,
                Operation::Catalog(Catalog::Schemas),
                RunControl::new(),
                Instant::now() + Duration::from_secs(5),
                |_| driver.clone(),
            )
            .await;
            assert!(outcome.is_err());
            assert_eq!(driver.0.load(Ordering::Relaxed), 0, "{change}");
            assert_eq!(lookup.0.load(Ordering::Relaxed), usize::from(change != "disabled"));
        }
    }

    #[test]
    fn interrupted_or_unknown_grants_cannot_follow_edits() {
        let tmp = tempfile::tempdir().unwrap();
        let profiles = ProfileStore::new(tmp.path());
        migrate(&profiles, &ProjectStore::new(tmp.path())).unwrap();
        let stored = profiles.save(input("id"), Some(CliAccess::ReadOnly)).unwrap();
        for (key, value) in [("host", "new"), ("id", "other"), ("user", "someone")] {
            let mut wire = serde_json::to_value(&stored).unwrap();
            wire[key] = value.into();
            let edited: crate::profiles::StoredProfile = serde_json::from_value(wire).unwrap();
            assert_eq!(edited.cli_access(), CliAccess::Disabled);
        }
        let mut wire = serde_json::to_value(&stored).unwrap();
        wire["cliGrant"]["access"] = "unknown".into();
        let edited: crate::profiles::StoredProfile = serde_json::from_value(wire).unwrap();
        assert_eq!(edited.cli_access(), CliAccess::Disabled);
    }
}
