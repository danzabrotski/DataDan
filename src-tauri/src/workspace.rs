//! The UI workspace (open tabs, layout) in `<app_data_dir>/workspace.json`.
//! Opaque JSON owned by the frontend; it never contains secrets.

use std::fs;
use std::path::{Path, PathBuf};

use crate::error::AppError;
use crate::fsutil::atomic_write;

pub struct WorkspaceStore {
    path: PathBuf,
}

impl WorkspaceStore {
    pub fn new(data_dir: &Path) -> Self {
        WorkspaceStore { path: data_dir.join("workspace.json") }
    }

    /// The saved state, or `null` when it is missing or unreadable.
    pub fn load(&self) -> serde_json::Value {
        match fs::read(&self.path) {
            Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
                tracing::warn!("workspace file is unreadable; starting fresh");
                serde_json::Value::Null
            }),
            Err(_) => serde_json::Value::Null,
        }
    }

    pub fn save(&self, state: &serde_json::Value) -> Result<(), AppError> {
        let json = serde_json::to_vec(state)
            .map_err(|e| AppError::internal(format!("Couldn't encode the workspace: {e}")))?;
        atomic_write(&self.path, &json)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_or_damaged_is_null() {
        let dir = tempfile::tempdir().unwrap();
        let store = WorkspaceStore::new(dir.path());
        assert_eq!(store.load(), serde_json::Value::Null);
        fs::write(dir.path().join("workspace.json"), "{oops").unwrap();
        assert_eq!(store.load(), serde_json::Value::Null);
        let state = serde_json::json!({"tabs": [1, 2]});
        store.save(&state).unwrap();
        assert_eq!(store.load(), state);
    }
}
