//! Projects in `<app_data_dir>/projects.json`: named groups of connections.
//! There is always at least one; the Default project has the fixed id
//! [`DEFAULT_PROJECT_ID`]. [`migrate`] runs once at startup and puts every
//! connection without a known project into it.

use std::collections::HashSet;
use std::fs;
use std::io::ErrorKind as IoErrorKind;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::AppError;
use crate::fsutil::{atomic_write, io_error};
use crate::model::ProjectIconSource;

/// An icon as recorded in `projects.json`: the stored file's name (in
/// `project-icons/`) and where it came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredIcon {
    pub file: String,
    pub source: ProjectIconSource,
}


use crate::model::{DEFAULT_PROJECT_ID, DEFAULT_PROJECT_NAME, Project, ProjectIcon, ProjectInput};
use crate::profiles::{ProfileStore, now_rfc3339};

const FILE_VERSION: u32 = 1;

/// A project as stored on disk.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredProject {
    pub id: String,
    pub name: String,
    /// The stored icon; absent in files written before icons existed.
    #[serde(default)]
    pub icon: Option<StoredIcon>,
    pub created_at: String,
    pub updated_at: String,
}

impl StoredProject {
    fn new(id: &str, name: &str) -> Self {
        let now = now_rfc3339();
        StoredProject { id: id.to_owned(), name: name.to_owned(), icon: None, created_at: now.clone(), updated_at: now }
    }

    /// The wire shape: the icon file becomes a `data:` URL (none when the file is missing).
    pub fn to_project(&self, load: impl Fn(&str) -> Option<String>) -> Project {
        let icon = self.icon.as_ref().and_then(|icon| {
            load(&icon.file).map(|data_url| ProjectIcon { data_url, source: icon.source.clone() })
        });
        Project {
            id: self.id.clone(),
            name: self.name.clone(),
            icon,
            created_at: self.created_at.clone(),
            updated_at: self.updated_at.clone(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct ProjectsFile {
    version: u32,
    projects: Vec<StoredProject>,
}

pub struct ProjectStore {
    path: PathBuf,
    lock: Mutex<()>,
}

/// The error for a project id that names no project.
pub fn missing_project() -> AppError {
    AppError::invalid_input("This project doesn't exist any more. It may have been deleted.")
}

fn same_name(a: &str, b: &str) -> bool {
    a.to_lowercase() == b.to_lowercase()
}

/// `base`, or `base 2`, `base 3`… : the first that no project uses.
fn free_name(projects: &[StoredProject], base: &str) -> String {
    let taken = |name: &str| projects.iter().any(|p| same_name(&p.name, name));
    if !taken(base) {
        return base.to_owned();
    }
    (2..).map(|n| format!("{base} {n}")).find(|name| !taken(name)).expect("an unused name")
}

impl ProjectStore {
    pub fn new(data_dir: &Path) -> Self {
        ProjectStore { path: data_dir.join("projects.json"), lock: Mutex::new(()) }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    fn read(&self) -> Result<Vec<StoredProject>, AppError> {
        let bytes = match fs::read(&self.path) {
            Ok(bytes) => bytes,
            Err(e) if e.kind() == IoErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(io_error("read", &self.path, &e)),
        };
        let damaged = |detail: String| {
            AppError::storage(format!("The saved projects file {} is damaged and couldn't be read.", self.path.display()))
                .with_detail(detail)
                .with_hint("Fix or move the file aside; DataDan creates a new one when it starts.")
        };
        let file: ProjectsFile = serde_json::from_slice(&bytes).map_err(|e| damaged(e.to_string()))?;
        if file.version != FILE_VERSION {
            return Err(AppError::storage(format!(
                "The projects file {} was written by a newer version of DataDan.",
                self.path.display()
            ))
            .with_hint("Update DataDan to open it."));
        }
        Ok(file.projects)
    }

    fn write(&self, projects: Vec<StoredProject>) -> Result<(), AppError> {
        let file = ProjectsFile { version: FILE_VERSION, projects };
        let json = serde_json::to_vec_pretty(&file)
            .map_err(|e| AppError::internal(format!("Couldn't encode projects: {e}")))?;
        atomic_write(&self.path, &json)
    }

    pub fn list(&self) -> Result<Vec<StoredProject>, AppError> {
        let _guard = self.lock.lock().unwrap();
        self.read()
    }

    pub fn get(&self, id: &str) -> Result<Option<StoredProject>, AppError> {
        Ok(self.list()?.into_iter().find(|p| p.id == id))
    }

    pub fn exists(&self, id: &str) -> Result<bool, AppError> {
        Ok(self.get(id)?.is_some())
    }

    /// Creates a project or renames an existing one (keeping `id` and
    /// `createdAt`). The name is trimmed, 1–64 characters, and unique ignoring case.
    pub fn save(&self, input: &ProjectInput) -> Result<StoredProject, AppError> {
        let name = input.validated_name()?;
        let _file = crate::fsutil::config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut projects = self.read()?;
        if projects.iter().any(|p| p.id != input.id && same_name(&p.name, &name)) {
            return Err(AppError::invalid_input(format!("A project named \"{name}\" already exists."))
                .with_hint("Choose another name."));
        }
        let stored = match projects.iter_mut().find(|p| p.id == input.id) {
            Some(existing) => {
                if existing.name != name {
                    existing.name = name;
                    existing.updated_at = now_rfc3339();
                }
                existing.clone()
            }
            None => {
                let stored = StoredProject::new(&input.id, &name);
                projects.push(stored.clone());
                stored
            }
        };
        self.write(projects)?;
        Ok(stored)
    }

    /// Sets or clears a project's icon; returns the project and the icon it replaced.
    pub fn set_icon(&self, id: &str, icon: Option<StoredIcon>) -> Result<(StoredProject, Option<StoredIcon>), AppError> {
        let _file = crate::fsutil::config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut projects = self.read()?;
        let project = projects.iter_mut().find(|p| p.id == id).ok_or_else(missing_project)?;
        let previous = std::mem::replace(&mut project.icon, icon);
        project.updated_at = now_rfc3339();
        let stored = project.clone();
        self.write(projects)?;
        Ok((stored, previous))
    }

    /// Refuses to remove the last project; a missing id is not an error.
    pub fn check_removable(&self, id: &str) -> Result<bool, AppError> {
        let projects = self.list()?;
        if !projects.iter().any(|p| p.id == id) {
            return Ok(false);
        }
        if projects.len() <= 1 {
            return Err(AppError::invalid_input("The last project can't be deleted.")
                .with_hint("Create another project first, or rename this one."));
        }
        Ok(true)
    }

    /// Removes by id; returns whether it existed. Refuses the last project.
    pub fn remove(&self, id: &str) -> Result<bool, AppError> {
        let _file = crate::fsutil::config_lock(self.path.parent().unwrap(), true)?;
        let _guard = self.lock.lock().unwrap();
        let mut projects = self.read()?;
        if !projects.iter().any(|p| p.id == id) {
            return Ok(false);
        }
        if projects.len() <= 1 {
            return Err(AppError::invalid_input("The last project can't be deleted."));
        }
        projects.retain(|p| p.id != id);
        self.write(projects)?;
        Ok(true)
    }
}

/// What [`migrate`] changed.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct Migration {
    /// The Default project had to be created.
    pub created_default: bool,
    /// Connections moved into the Default project.
    pub assigned: usize,
    /// `connections.json` was upgraded from version 1 (and backed up).
    pub upgraded_v1: bool,
}

/// The startup migration. Gives a fresh data folder its Default project,
/// puts every connection without a known project into it, and upgrades
/// `connections.json` from version 1 to 2, keeping the original once as
/// `connections.v1.json.bak`. `projects.json` is written before
/// `connections.json`, so no connection ever names a project that isn't on
/// disk. Running it again changes nothing.
///
/// Hold a single exclusive lock across both file changes.
pub fn migrate(profiles: &ProfileStore, projects: &ProjectStore) -> Result<Migration, AppError> {
    let _file = crate::fsutil::config_lock(projects.path.parent().unwrap(), true)?;
    let mut report = Migration::default();
    let file = profiles.read_file()?;
    let mut list = projects.list()?;
    let known: HashSet<&str> = list.iter().map(|p| p.id.as_str()).collect();
    let dangling = file.profiles.iter().filter(|p| !known.contains(p.profile.project_id.as_str())).count();

    if (list.is_empty() || dangling > 0) && !known.contains(DEFAULT_PROJECT_ID) {
        let name = free_name(&list, DEFAULT_PROJECT_NAME);
        list.push(StoredProject::new(DEFAULT_PROJECT_ID, &name));
        projects.write(list)?;
        report.created_default = true;
    }

    if file.version < 2 || dangling > 0 {
        if file.version < 2 {
            profiles.backup_v1()?;
            report.upgraded_v1 = true;
        }
        let mut stored = file.profiles;
        let known: HashSet<String> = projects.list()?.into_iter().map(|p| p.id).collect();
        for profile in &mut stored {
            if file.version < 2 { profile.revoke(); }
            if !known.contains(&profile.profile.project_id) {
                profile.revoke();
                profile.profile.project_id = DEFAULT_PROJECT_ID.to_owned();
                report.assigned += 1;
            }
        }
        profiles.write_file(stored)?;
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::ErrorKind;

    fn input(id: &str, name: &str) -> ProjectInput {
        ProjectInput { id: id.into(), name: name.into() }
    }

    const V1: &str = r#"{
  "version": 1,
  "profiles": [
    {
      "id": "c1", "engine": "postgres", "name": "Local", "color": "blue",
      "host": "localhost", "port": 5432, "database": "postgres", "user": "postgres",
      "ssl": { "mode": "prefer", "caCertPath": null }, "connectTimeoutSec": 10,
      "readOnly": false, "transport": { "_tag": "Direct" },
      "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-02T00:00:00.000Z"
    },
    {
      "id": "c2", "engine": "postgres", "name": "Prod", "color": "red",
      "host": "db.example.com", "port": 5432, "database": "app", "user": "app",
      "ssl": { "mode": "require", "caCertPath": null }, "connectTimeoutSec": 10,
      "readOnly": true, "transport": { "_tag": "Direct" },
      "createdAt": "2026-01-01T00:00:00.000Z", "updatedAt": "2026-01-01T00:00:00.000Z"
    }
  ]
}"#;

    fn stores(dir: &Path) -> (ProfileStore, ProjectStore) {
        (ProfileStore::new(dir), ProjectStore::new(dir))
    }

    #[test]
    fn a_v1_file_migrates_into_the_default_project() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("connections.json"), V1).unwrap();
        let (profiles, projects) = stores(dir.path());
        let report = migrate(&profiles, &projects).unwrap();
        assert_eq!(report, Migration { created_default: true, assigned: 2, upgraded_v1: true });

        let list = projects.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].id, DEFAULT_PROJECT_ID);
        assert_eq!(list[0].name, "Default project");

        let stored = profiles.list().unwrap();
        assert_eq!(stored.len(), 2);
        assert!(stored.iter().all(|p| p.profile.project_id == DEFAULT_PROJECT_ID));
        // Everything else is kept as it was.
        assert_eq!(stored[0].created_at, "2026-01-01T00:00:00.000Z");
        assert_eq!(stored[0].updated_at, "2026-01-02T00:00:00.000Z");
        assert!(stored[1].profile.read_only);

        let on_disk: serde_json::Value =
            serde_json::from_slice(&fs::read(dir.path().join("connections.json")).unwrap()).unwrap();
        assert_eq!(on_disk["version"], 2);
        assert_eq!(on_disk["profiles"][0]["projectId"], "default");
        assert_eq!(fs::read_to_string(dir.path().join("connections.v1.json.bak")).unwrap(), V1);
    }

    #[test]
    fn running_the_migration_twice_changes_nothing() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("connections.json"), V1).unwrap();
        let (profiles, projects) = stores(dir.path());
        migrate(&profiles, &projects).unwrap();
        let connections = fs::read(dir.path().join("connections.json")).unwrap();
        let projects_file = fs::read(dir.path().join("projects.json")).unwrap();

        assert_eq!(migrate(&profiles, &projects).unwrap(), Migration::default());
        assert_eq!(fs::read(dir.path().join("connections.json")).unwrap(), connections);
        assert_eq!(fs::read(dir.path().join("projects.json")).unwrap(), projects_file);
    }

    #[test]
    fn the_backup_is_written_once() {
        let dir = tempfile::tempdir().unwrap();
        let bak = dir.path().join("connections.v1.json.bak");
        fs::write(&bak, "an older backup").unwrap();
        fs::write(dir.path().join("connections.json"), V1).unwrap();
        let (profiles, projects) = stores(dir.path());
        migrate(&profiles, &projects).unwrap();
        assert_eq!(fs::read_to_string(&bak).unwrap(), "an older backup");
    }

    #[test]
    fn a_fresh_folder_gets_one_default_project() {
        let dir = tempfile::tempdir().unwrap();
        let (profiles, projects) = stores(dir.path());
        let report = migrate(&profiles, &projects).unwrap();
        assert_eq!(report, Migration { created_default: true, assigned: 0, upgraded_v1: false });
        let list = projects.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!((list[0].id.as_str(), list[0].name.as_str()), (DEFAULT_PROJECT_ID, "Default project"));
        assert!(!dir.path().join("connections.json").exists());
        assert!(!dir.path().join("connections.v1.json.bak").exists());
        assert_eq!(migrate(&profiles, &projects).unwrap(), Migration::default());
    }

    #[test]
    fn a_dangling_project_id_is_repaired() {
        let dir = tempfile::tempdir().unwrap();
        let (profiles, projects) = stores(dir.path());
        migrate(&profiles, &projects).unwrap();
        projects.save(&input("p1", "Shop")).unwrap();
        projects.remove(DEFAULT_PROJECT_ID).unwrap();
        let mut gone = crate::profiles::tests::input("gone");
        gone.project_id = "deleted-project".into();
        let mut kept = crate::profiles::tests::input("kept");
        kept.project_id = "p1".into();
        profiles.upsert(gone).unwrap();
        profiles.upsert(kept).unwrap();

        let report = migrate(&profiles, &projects).unwrap();
        assert_eq!(report, Migration { created_default: true, assigned: 1, upgraded_v1: false });
        assert_eq!(profiles.get("gone").unwrap().unwrap().profile.project_id, DEFAULT_PROJECT_ID);
        assert_eq!(profiles.get("kept").unwrap().unwrap().profile.project_id, "p1");
        assert_eq!(projects.list().unwrap().len(), 2);
        assert!(!dir.path().join("connections.v1.json.bak").exists());
    }

    #[test]
    fn a_renamed_default_project_is_found_by_id() {
        let dir = tempfile::tempdir().unwrap();
        let (profiles, projects) = stores(dir.path());
        migrate(&profiles, &projects).unwrap();
        projects.save(&input(DEFAULT_PROJECT_ID, "Work")).unwrap();
        let mut orphan = crate::profiles::tests::input("o");
        orphan.project_id = "nope".into();
        profiles.upsert(orphan).unwrap();
        let report = migrate(&profiles, &projects).unwrap();
        assert!(!report.created_default);
        assert_eq!(report.assigned, 1);
        let list = projects.list().unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Work");
    }

    #[test]
    fn a_default_project_name_already_taken_gets_a_number() {
        let dir = tempfile::tempdir().unwrap();
        let (profiles, projects) = stores(dir.path());
        projects.save(&input("p1", "default PROJECT")).unwrap();
        let mut orphan = crate::profiles::tests::input("o");
        orphan.project_id = "nope".into();
        profiles.upsert(orphan).unwrap();
        migrate(&profiles, &projects).unwrap();
        let default = projects.get(DEFAULT_PROJECT_ID).unwrap().unwrap();
        assert_eq!(default.name, "Default project 2");
    }

    #[test]
    fn renaming_keeps_id_and_created_at() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProjectStore::new(dir.path());
        let first = store.save(&input("p1", "Shop")).unwrap();
        std::thread::sleep(std::time::Duration::from_millis(5));
        let renamed = store.save(&input("p1", "  Store  ")).unwrap();
        assert_eq!(renamed.id, "p1");
        assert_eq!(renamed.name, "Store");
        assert_eq!(renamed.created_at, first.created_at);
        assert_ne!(renamed.updated_at, first.updated_at);
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn name_rules() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProjectStore::new(dir.path());
        store.save(&input("p1", "Shop")).unwrap();
        for bad in ["", "   ", &"x".repeat(65)] {
            let err = store.save(&input("p2", bad)).unwrap_err();
            assert_eq!(err.kind, ErrorKind::InvalidInput, "{bad:?}");
        }
        let err = store.save(&input("p2", " sHOP ")).unwrap_err();
        assert_eq!(err.kind, ErrorKind::InvalidInput);
        assert!(err.message.contains("already exists"), "{}", err.message);
        // A project may keep its own name with a different case.
        assert_eq!(store.save(&input("p1", "SHOP")).unwrap().name, "SHOP");
        assert!(store.save(&input("p2", &"x".repeat(64))).is_ok());
        assert_eq!(store.list().unwrap().len(), 2);
    }

    #[test]
    fn the_last_project_cant_be_removed() {
        let dir = tempfile::tempdir().unwrap();
        let store = ProjectStore::new(dir.path());
        store.save(&input("p1", "One")).unwrap();
        store.save(&input("p2", "Two")).unwrap();
        assert!(store.check_removable("p1").unwrap());
        assert!(store.remove("p1").unwrap());
        assert_eq!(store.check_removable("p2").unwrap_err().kind, ErrorKind::InvalidInput);
        assert_eq!(store.remove("p2").unwrap_err().kind, ErrorKind::InvalidInput);
        assert!(!store.check_removable("missing").unwrap());
        assert!(!store.remove("missing").unwrap());
        assert_eq!(store.list().unwrap().len(), 1);
    }

    #[test]
    fn set_icon_returns_the_previous_one_and_files_without_icons_still_read() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join("projects.json"),
            r#"{"version":1,"projects":[{"id":"default","name":"Default project","createdAt":"t","updatedAt":"t"}]}"#,
        )
        .unwrap();
        let store = ProjectStore::new(dir.path());
        assert_eq!(store.list().unwrap()[0].icon, None);
        let icon = StoredIcon {
            file: "default.png".into(),
            source: crate::model::ProjectIconSource::File { file_name: "a.png".into() },
        };
        let (stored, previous) = store.set_icon("default", Some(icon.clone())).unwrap();
        assert_eq!((stored.icon.as_ref(), previous), (Some(&icon), None));
        let (_, previous) = store.set_icon("default", None).unwrap();
        assert_eq!(previous, Some(icon));
        assert_eq!(store.set_icon("nope", None).unwrap_err().kind, ErrorKind::InvalidInput);
    }

    #[test]
    fn damaged_or_newer_files_are_storage_errors() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("projects.json"), "{nope").unwrap();
        let err = ProjectStore::new(dir.path()).list().unwrap_err();
        assert_eq!(err.kind, ErrorKind::Storage);
        assert!(err.hint.is_some());
        fs::write(dir.path().join("projects.json"), r#"{"version": 9, "projects": []}"#).unwrap();
        assert_eq!(ProjectStore::new(dir.path()).list().unwrap_err().kind, ErrorKind::Storage);
    }
}
