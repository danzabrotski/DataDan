//! Read-only selection. No secret store or driver is needed for discovery.
use crate::error::{AppError, AppResult};
use crate::fsutil::config_lock;
use crate::model::{CliAccess, ConnectionProfileInput};
use crate::profiles::{ProfileStore, StoredProfile};
use crate::projects::{ProjectStore, StoredProject};
use std::collections::HashSet;
use std::path::Path;

#[derive(Default)]
pub struct Selector {
    pub project: Option<String>,
    pub connection: String,
    pub database: Option<String>,
}

pub struct Snapshot {
    projects: Vec<StoredProject>,
    profiles: Vec<StoredProfile>,
}

fn denied() -> AppError {
    AppError::read_only("No matching CLI permission. Check the saved connection in Desktop.")
}

fn unique<T>(mut matches: impl Iterator<Item = T>) -> AppResult<T> {
    let first = matches.next().ok_or_else(denied)?;
    if matches.next().is_some() {
        return Err(AppError::invalid_input("Ambiguous target. Specify a stable ID."));
    }
    Ok(first)
}

pub struct Connection<'a> {
    pub id: &'a str,
    pub project_id: &'a str,
    pub name: &'a str,
    pub database: &'a str,
    pub access: CliAccess,
}

impl Snapshot {
    pub fn load(dir: &Path) -> AppResult<Self> {
        if !dir
            .try_exists()
            .map_err(|_| AppError::storage("Cannot access Desktop data."))?
        {
            return Ok(Self {
                projects: vec![],
                profiles: vec![],
            });
        }
        let _guard = config_lock(dir, false)?;
        let projects = ProjectStore::new(dir).list()?;
        let file = ProfileStore::new(dir).read_file()?;
        let mut ids = HashSet::new();
        let mut project_ids = HashSet::new();
        if file.version != 2
            || projects
                .iter()
                .any(|p| p.id.trim().is_empty() || !project_ids.insert(&p.id))
            || file.profiles.iter().any(|p| {
                !ids.insert(&p.profile.id)
                    || !project_ids.contains(&p.profile.project_id)
                    || p.profile.validate().is_err()
            })
        {
            return Err(AppError::storage("Open Desktop to check or upgrade your profiles."));
        }
        Ok(Self {
            projects,
            profiles: file.profiles,
        })
    }

    pub fn projects(&self) -> impl Iterator<Item = (&str, &str)> {
        self.projects
            .iter()
            .filter(|p| {
                self.profiles
                    .iter()
                    .any(|c| c.profile.project_id == p.id && c.cli_access() != CliAccess::Disabled)
            })
            .map(|p| (p.id.as_str(), p.name.as_str()))
    }

    fn project_id(&self, project: Option<&str>) -> AppResult<Option<&str>> {
        project
            .map(|key| {
                unique(
                    self.projects
                        .iter()
                        .filter(|p| p.id == key || p.name == key)
                        .map(|p| p.id.as_str()),
                )
            })
            .transpose()
    }

    pub fn connections(&self, project: Option<&str>) -> AppResult<Vec<Connection<'_>>> {
        let id = self.project_id(project)?;
        Ok(self
            .profiles
            .iter()
            .filter(|p| p.cli_access() != CliAccess::Disabled && id.is_none_or(|id| id == p.profile.project_id))
            .map(|p| Connection {
                id: &p.profile.id,
                name: &p.profile.name,
                project_id: &p.profile.project_id,
                database: &p.profile.database,
                access: p.cli_access(),
            })
            .collect())
    }

    pub(crate) fn resolve(&self, selector: &Selector, sql: bool) -> AppResult<&StoredProfile> {
        let project = self.project_id(selector.project.as_deref())?;
        let c = unique(self.profiles.iter().filter(|c| {
            let p = &c.profile;
            project.is_none_or(|id| p.project_id == id)
                && (p.name == selector.connection || p.id == selector.connection)
        }))?;
        if selector.database.as_ref().is_some_and(|db| db != &c.profile.database)
            || c.cli_access() == CliAccess::Disabled
            || (sql && c.cli_access() != CliAccess::ReadOnly)
        {
            return Err(denied());
        }
        Ok(c)
    }
}

pub(crate) fn recheck<'a>(
    dir: &Path,
    selector: &Selector,
    sql: bool,
    expected: &'a StoredProfile,
) -> AppResult<&'a ConnectionProfileInput> {
    if Snapshot::load(dir)?.resolve(selector, sql)? != expected {
        return Err(denied());
    }
    Ok(&expected.profile)
}

pub fn data_dir() -> AppResult<std::path::PathBuf> {
    dirs::data_dir()
        .map(|dir| dir.join(crate::secrets::KEYCHAIN_SERVICE))
        .ok_or_else(|| AppError::storage("No app data directory."))
}
