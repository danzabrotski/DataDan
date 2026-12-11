//! Connection profiles in `<app_data_dir>/connections.json`: metadata only.
//! A password is never part of a profile; `hasPassword` is computed from the
//! secret store when profiles are returned.

use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::fsutil::{atomic_write, io_error};
use crate::model::ConnectionProfileInput;

const FILE_VERSION: u32 = 1;

/// A profile as stored on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProfile {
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

    fn read(&self) -> Result<Vec<StoredProfile>, AppError> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == IoErrorKind::NotFound => return Ok(Vec::new()),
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
        Ok(file.profiles)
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

    /// Inserts or replaces by id; keeps `createdAt` of an existing profile.
    pub fn upsert(&self, profile: ConnectionProfileInput) -> Result<StoredProfile, AppError> {
        let _guard = self.lock.lock().unwrap();
        let mut profiles = self.read()?;
        let now = now_rfc3339();
        let stored = match profiles.iter_mut().find(|p| p.profile.id == profile.id) {
            Some(existing) => {
                existing.profile = profile;
                existing.updated_at = now;
                existing.clone()
            }
            None => {
                let stored =
                    StoredProfile { profile, created_at: now.clone(), updated_at: now };
                profiles.push(stored.clone());
                stored
            }
        };
        self.write(profiles)?;
        Ok(stored)
    }

    /// Adds a new profile; fails when the id is taken.
    pub fn insert_new(&self, profile: ConnectionProfileInput) -> Result<StoredProfile, AppError> {
        let _guard = self.lock.lock().unwrap();
        let mut profiles = self.read()?;
        if profiles.iter().any(|p| p.profile.id == profile.id) {
            return Err(AppError::invalid_input(format!(
                "A connection with id {} already exists.",
                profile.id
            )));
        }
        let now = now_rfc3339();
        let stored = StoredProfile { profile, created_at: now.clone(), updated_at: now };
        profiles.push(stored.clone());
        self.write(profiles)?;
        Ok(stored)
    }

    /// Removes by id; returns whether it existed.
    pub fn remove(&self, id: &str) -> Result<bool, AppError> {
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
mod tests {
    use super::*;
    use crate::model::*;

    fn input(id: &str) -> ConnectionProfileInput {
        ConnectionProfileInput {
            id: id.into(),
            engine: Engine::Postgres,
            name: "Local".into(),
            color: ColorTag::Blue,
            host: "localhost".into(),
            port: 5432,
            database: "postgres".into(),
            user: "postgres".into(),
            ssl: SslSettings { mode: SslMode::Prefer, ca_cert_path: None },
            connect_timeout_sec: 10,
            read_only: false,
            transport: Transport::Direct,
        }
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
    fn damaged_file_is_a_storage_error() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("connections.json"), "{nope").unwrap();
        let err = ProfileStore::new(dir.path()).list().unwrap_err();
        assert_eq!(err.kind, crate::error::ErrorKind::Storage);
    }
}
