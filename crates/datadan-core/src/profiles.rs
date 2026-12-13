//! Connection profiles in `<app_data_dir>/connections.json`: metadata only.
//! A password is never part of a profile; `hasPassword` is computed from the
//! secret store when profiles are returned.
//!
//! File version 2 gives every profile a `projectId`. Version 1 files (0.1.x)
//! are still read; [`crate::projects::migrate`] upgrades them at startup.

use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::fsutil::{atomic_write, config_lock, io_error};
use crate::model::{CliAccess, ConnectionProfileInput};

const FILE_VERSION: u32 = 2;

/// Where [`crate::projects::migrate`] keeps a version 1 file, once.
pub const V1_BACKUP_FILE: &str = "connections.v1.json.bak";

/// Stored in the same atomic replacement as the profile. Even if an older
/// Desktop edits the target, a previous approval must never follow it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
struct Grant {
    access: CliAccess,
    target: ConnectionProfileInput,
}

fn target(profile: &ConnectionProfileInput) -> ConnectionProfileInput {
    let mut target = profile.clone();
    target.name.clear();
    target.color = crate::model::ColorTag::Gray;
    target.connect_timeout_sec = 0;
    target
}

impl StoredProfile {
    pub fn cli_access(&self) -> CliAccess {
        self.grant.as_ref().filter(|g| g.target == target(&self.profile))
            .map(|g|g.access).unwrap_or_default()
    }

    pub(crate) fn revoke(&mut self) {
        self.grant = None;
    }
}

/// A profile as stored on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProfile {
    #[serde(default, rename = "cliGrant", skip_serializing_if = "Option::is_none")]
    grant: Option<Grant>,
    #[serde(flatten)]
    pub profile: ConnectionProfileInput,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Serialize, Deserialize)]
struct ProfilesFile {
    version: u32,
    profiles: Vec<StoredProfile>,
}

/// The file as read, before any migration.
pub struct ProfilesOnDisk {
    /// The file's version; a missing file reads as the current one.
    pub version: u32,
    pub profiles: Vec<StoredProfile>,
}

pub struct ProfileStore {
    path: PathBuf,
    lock: Mutex<()>,
}

/// The current time as RFC 3339 UTC with milliseconds, e.g. `2026-12-10T17:33:28.123Z`.
pub fn now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

impl ProfileStore {
    pub fn new(data_dir: &Path) -> Self {
        ProfileStore { path: data_dir.join("connections.json"), lock: Mutex::new(()) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn read_unlocked(&self) -> Result<ProfilesOnDisk, AppError> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == IoErrorKind::NotFound => {
                return Ok(ProfilesOnDisk { version: FILE_VERSION, profiles: Vec::new() });
            }
            Err(e) => return Err(io_error("read", &self.path, &e)),
        };
        let file: ProfilesFile = serde_json::from_slice(&bytes).map_err(|e| {
            AppError::storage(format!(
                "The saved connections file {} is damaged and couldn't be read.",
                self.path.display()
            ))
            .with_detail(e.to_string())
            .with_hint("Fix or move the file aside; DataDan creates a new one on the next save.")
        })?;
        if file.version == 0 || file.version > FILE_VERSION {
            return Err(AppError::storage(format!(
                "The connections file {} was written by a newer version of DataDan.",
                self.path.display()
            ))
            .with_hint("Update DataDan to open it."));
        }
        Ok(ProfilesOnDisk { version: file.version, profiles: file.profiles })
    }

    fn read(&self) -> Result<Vec<StoredProfile>, AppError> {
        Ok(self.read_unlocked()?.profiles)
    }

    /// The file with its version, for the startup migration.
    pub(crate) fn read_file(&self) -> Result<ProfilesOnDisk, AppError> {
        let _guard = self.lock.lock().unwrap();
        self.read_unlocked()
    }

    /// Writes the profiles as the current version (the startup migration).
    pub(crate) fn write_file(&self, profiles: Vec<StoredProfile>) -> Result<(), AppError> {
        let _guard = self.lock.lock().unwrap();
        self.write(profiles)
    }

    /// Copies the file to [`V1_BACKUP_FILE`] unless that exists already.
    pub(crate) fn backup_v1(&self) -> Result<(), AppError> {
        let _guard = self.lock.lock().unwrap();
        let backup = self.path.with_file_name(V1_BACKUP_FILE);
        if backup.exists() {
            return Ok(());
        }
        match fs::read(&self.path) {
            Ok(bytes) => atomic_write(&backup, &bytes),
            Err(e) if e.kind() == IoErrorKind::NotFound => Ok(()),
            Err(e) => Err(io_error("read", &self.path, &e)),
        }
    }

    /// Profiles of one project.
    pub fn in_project(&self, project_id: &str) -> Result<Vec<StoredProfile>, AppError> {
        Ok(self.list()?.into_iter().filter(|p| p.profile.project_id == project_id).collect())
    }

    fn write(&self, profiles: Vec<StoredProfile>) -> Result<(), AppError> {
        let file = ProfilesFile { version: FILE_VERSION, profiles };
        let json = serde_json::to_vec_pretty(&file)
            .map_err(|e| AppError::internal(format!("Couldn't encode connections: {e}")))?;
        atomic_write(&self.path, &json)
    }

    pub fn list(&self) -> Result<Vec<StoredProfile>, AppError> {
        let _guard = self.lock.lock().unwrap();
        self.read()
    }

    pub fn get(&self, id: &str) -> Result<Option<StoredProfile>, AppError> {
        Ok(self.list()?.into_iter().find(|p| p.profile.id == id))
    }

    /// Fail closed if Desktop exits during a keychain change. Never let
    /// the old target use a password intended for a replacement endpoint.
    pub fn revoke_cli(&self, id: &str) -> Result<(), AppError> {
        let _file = config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut profiles = self.read()?;
        if let Some(p) = profiles.iter_mut().find(|p| p.profile.id == id && p.grant.is_some()) {
            p.revoke();
            p.updated_at = now_rfc3339();
            self.write(profiles)?;
        }
        Ok(())
    }

    /// Inserts or replaces by id; keeps `createdAt` of an existing profile.
    pub fn upsert(&self, profile: ConnectionProfileInput) -> Result<StoredProfile, AppError> {
        self.save(profile, None)
    }

    pub fn save(&self, profile: ConnectionProfileInput, access: Option<CliAccess>) -> Result<StoredProfile, AppError> {
        let _file = config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut profiles = self.read()?;
        let now = now_rfc3339();
        let grant = |level| (level != CliAccess::Disabled).then(|| Grant { access: level, target: target(&profile) });
        let stored = match profiles.iter_mut().find(|p| p.profile.id == profile.id) {
            Some(existing) => {
                existing.grant = if target(&existing.profile) == target(&profile) {
                    grant(access.unwrap_or_else(||existing.cli_access()))
                } else {
                    None
                };
                existing.profile = profile;
                existing.updated_at = now;
                existing.clone()
            }
            None => {
                let stored =
                    StoredProfile { grant: grant(access.unwrap_or_default()), profile, created_at: now.clone(), updated_at: now };
                profiles.push(stored.clone());
                stored
            }
        };
        self.write(profiles)?;
        Ok(stored)
    }

    /// Adds a new profile; fails when the id is taken.
    pub fn insert_new(&self, profile: ConnectionProfileInput) -> Result<StoredProfile, AppError> {
        let _file = config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut profiles = self.read()?;
        if profiles.iter().any(|p| p.profile.id == profile.id) {
            return Err(AppError::invalid_input(format!(
                "A connection with id {} already exists.",
                profile.id
            )));
        }
        let now = now_rfc3339();
        let stored = StoredProfile { grant: None, profile, created_at: now.clone(), updated_at: now };
        profiles.push(stored.clone());
        self.write(profiles)?;
        Ok(stored)
    }

    /// Removes by id; returns whether it existed.
    pub fn remove(&self, id: &str) -> Result<bool, AppError> {
        let _file = config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut profiles = self.read()?;
        let before = profiles.len();
        profiles.retain(|p| p.profile.id != id);
        if profiles.len() == before {
            return Ok(false);
        }
        self.write(profiles)?;
        Ok(true)
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::model::*;

    pub(crate) fn input(id: &str) -> ConnectionProfileInput {
        ConnectionProfileInput {
            id: id.into(),
            project_id: DEFAULT_PROJECT_ID.into(),
            engine: Engine::Postgres,
            name: "Local".into(),
            color: ColorTag::Blue,
            host: "localhost".into(),
            port: 5432,
            database: "postgres".into(),
            user: "postgres".into(),
            ssl: SslSettings { mode: SslMode::Prefer, ca_cert_path: None },
            connect_timeout_sec: 10,
            environment: None,
            read_only: false,
            transport: Transport::Direct,
        }
    }

    #[test]
    fn production_settings_survive_reopening() {
        let dir = tempfile::tempdir().unwrap();
        let mut profile = input("prod");
        profile.environment = Some(crate::model::Environment {
            label: "Production".into(),
            confirm_sql: true,
            confirm_edits: false,
        });
        ProfileStore::new(dir.path()).upsert(profile.clone()).unwrap();
        let reopened = ProfileStore::new(dir.path()).list().unwrap();
        assert_eq!(reopened[0].profile.environment, profile.environment);
    }

    #[test]
    fn upsert_keeps_created_at_and_updates_updated_at() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProfileStore::new(dir.path());
        let first = store.upsert(input("a")).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let mut changed = input("a");
        changed.name = "Renamed".into();
        let second = store.upsert(changed).unwrap();
        assert_eq!(first.created_at, second.created_at);
        assert_ne!(first.updated_at, second.updated_at);
        assert_eq!(store.list().unwrap().len(), 1);
        assert!(first.created_at.ends_with('Z'));
    }

    #[test]
    fn remove_and_duplicate_ids() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProfileStore::new(dir.path());
        store.upsert(input("a")).unwrap();
        assert!(store.insert_new(input("a")).is_err());
        assert!(store.remove("a").unwrap());
        assert!(!store.remove("a").unwrap());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn writes_version_2_and_reads_version_1() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProfileStore::new(dir.path());
        store.upsert(input("a")).unwrap();
        let on_disk: serde_json::Value =
            serde_json::from_slice(&fs::read(store.path()).unwrap()).unwrap();
        assert_eq!(on_disk["version"], 2);
        assert_eq!(on_disk["profiles"][0]["projectId"], DEFAULT_PROJECT_ID);

        let mut v1 = on_disk.clone();
        v1["version"] = 1.into();
        v1["profiles"][0].as_object_mut().unwrap().remove("projectId");
        fs::write(store.path(), serde_json::to_vec(&v1).unwrap()).unwrap();
        let file = store.read_file().unwrap();
        assert_eq!(file.version, 1);
        assert_eq!(file.profiles[0].profile.project_id, "");

        v1["version"] = 3.into();
        fs::write(store.path(), serde_json::to_vec(&v1).unwrap()).unwrap();
        assert_eq!(store.list().unwrap_err().kind, crate::error::ErrorKind::Storage);
    }

    #[test]
    fn damaged_file_is_a_storage_error() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("connections.json"), "{nope").unwrap();
        let err = ProfileStore::new(dir.path()).list().unwrap_err();
        assert_eq!(err.kind, crate::error::ErrorKind::Storage);
    }
}
