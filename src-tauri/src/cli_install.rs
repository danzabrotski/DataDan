//! Only Desktop owns command installation. A receipt records the exact
//! destination so that even a broken link can be identified after a move.
use crate::error::{AppError, AppResult};
use crate::fsutil::{atomic_write, io_error};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Status,
    Install,
    Repair,
    Remove,
}

#[derive(Deserialize)]
pub struct Request {
    pub action: Action,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    path: String,
    directory: String,
    version: Option<String>,
    detected: Option<String>,
    state: &'static str,
    on_path: bool,
}

struct Install {
    command: PathBuf,
    target: PathBuf,
    receipt: PathBuf,
}

fn temporary(path: &Path) -> bool {
    path.starts_with("/Volumes")
        || path.starts_with("/tmp")
        || path.starts_with("/private/tmp")
        || path.starts_with(std::env::temp_dir())
        || path
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation" || c.as_os_str().to_string_lossy().starts_with(".mount_"))
}

#[cfg(windows)]
fn launcher(path: &Path) -> AppResult<String> {
    let path = path
        .to_str()
        .filter(|s| !s.contains(['\n', '\r', '"']))
        .ok_or_else(|| AppError::storage("Invalid command path."))?;
    Ok(format!(
        "@echo off\r\nsetlocal DisableDelayedExpansion\r\n\"{}\" %*\r\n",
        path.replace('%', "%%")
    ))
}

fn exists(path: &Path) -> AppResult<bool> {
    match path.symlink_metadata() {
        Ok(_) => Ok(true),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(e) => Err(io_error("inspect", path, &e)),
    }
}

impl Install {
    fn owned(&self) -> bool {
        let Ok(bytes) = fs::read(&self.receipt) else {
            return false;
        };
        let Ok(path) = serde_json::from_slice::<PathBuf>(&bytes) else {
            return false;
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            fs::symlink_metadata(&self.command).is_ok_and(|m| m.uid() == rustix::process::geteuid().as_raw())
                && fs::read_link(&self.command).is_ok_and(|p| p == path)
        }
        #[cfg(windows)]
        {
            self.command.symlink_metadata().is_ok_and(|m| m.is_file())
                && launcher(&path)
                    .is_ok_and(|expected| fs::read_to_string(&self.command).is_ok_and(|body| body == expected))
        }
    }

    fn state(&self) -> AppResult<&'static str> {
        if !exists(&self.command)? {
            return Ok("absent");
        }
        if !self.owned() {
            return Ok("conflict");
        }
        if fs::read(&self.receipt)
            .ok()
            .and_then(|b| serde_json::from_slice::<PathBuf>(&b).ok())
            .as_ref()
            == Some(&self.target)
            && self.target.is_file()
        {
            Ok("installed")
        } else {
            Ok("moved")
        }
    }

    fn apply(&self, action: Action, available: bool) -> AppResult<()> {
        let state = self.state()?;
        if action == Action::Status || (action == Action::Remove && state == "absent") {
            return Ok(());
        }
        if state == "conflict" {
            return Err(AppError::storage(
                "Another command occupies this path. DataDan left it unchanged.",
            ));
        }
        if action != Action::Remove {
            if !available {
                return Err(AppError::storage(
                    "Install DataDan in a permanent location with its bundled CLI first.",
                ));
            }
            if state == "installed" {
                return Ok(());
            }
            if state == "moved" && action != Action::Repair {
                return Err(AppError::storage(
                    "Use Repair to point the command to this installation.",
                ));
            }
        }
        let dir = self.command.parent().unwrap();
        if state != "absent" {
            if !self.owned() {
                return Err(AppError::storage("The command changed. Check the path again."));
            }
            fs::remove_file(&self.command).map_err(|e| io_error("remove", &self.command, &e))?;
        }
        if action == Action::Remove {
            fs::remove_file(&self.receipt).map_err(|e| io_error("remove", &self.receipt, &e))?;
            return Ok(());
        }
        fs::create_dir_all(dir).map_err(|e| io_error("create", dir, &e))?;
        let receipt =
            serde_json::to_vec(&self.target).map_err(|_| AppError::storage("Invalid installation path."))?;
        atomic_write(&self.receipt, &receipt)?;
        #[cfg(unix)]
        let result = std::os::unix::fs::symlink(&self.target, &self.command);
        #[cfg(windows)]
        let result = {
            use std::io::Write;
            let body = launcher(&self.target)?;
            fs::File::create_new(&self.command).and_then(|mut file| file.write_all(body.as_bytes()))
        };
        if let Err(e) = result {
            let _ = fs::remove_file(&self.receipt);
            return Err(io_error("install", &self.command, &e));
        }
        Ok(())
    }
}

pub fn manage(data: &Path, action: Action) -> AppResult<Status> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _lock = LOCK
        .lock()
        .map_err(|_| AppError::internal("Cannot inspect CLI installation."))?;
    let exe = std::env::current_exe()
        .and_then(fs::canonicalize)
        .map_err(|_| AppError::storage("Cannot locate Desktop."))?;
    let dir = dirs::home_dir()
        .ok_or_else(|| AppError::storage("Cannot locate your home folder."))?
        .join(".local/bin");
    let install = Install {
        command: dir.join(if cfg!(windows) { "datadan.cmd" } else { "datadan" }),
        target: exe.with_file_name(format!("datadan-cli{}", std::env::consts::EXE_SUFFIX)),
        receipt: data.join("cli-install.json"),
    };
    let version = if !temporary(&install.target) && install.target.is_file() {
        std::process::Command::new(&install.target)
            .arg("--version")
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| String::from_utf8(o.stdout).ok())
            .and_then(|s| s.trim().strip_prefix("datadan ").map(String::from))
    } else {
        None
    };
    install.apply(action, version.as_deref() == Some(env!("CARGO_PKG_VERSION")))?;
    let paths = std::env::var_os("PATH").unwrap_or_default();
    let detected = std::env::split_paths(&paths).filter(|p| p.is_absolute()).find_map(|p| {
        let names: &[&str] = if cfg!(windows) {
            &["datadan.com", "datadan.exe", "datadan.bat", "datadan.cmd"]
        } else {
            &["datadan"]
        };
        names.iter().map(|n| p.join(n)).find(|p| p.is_file())
    });
    Ok(Status {
        path: install.command.display().to_string(),
        directory: dir.display().to_string(),
        version,
        state: install.state()?,
        detected: detected.map(|p| p.display().to_string()),
        on_path: std::env::split_paths(&paths).any(|p| p == dir),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn safe_lifecycle() {
        let tmp = tempfile::tempdir().unwrap();
        let mut i = Install {
            command: tmp.path().join("bin space/datadan"),
            target: tmp.path().join("Data Dan/cli"),
            receipt: tmp.path().join("receipt"),
        };
        fs::create_dir_all(i.target.parent().unwrap()).unwrap();
        fs::write(&i.target, "v1").unwrap();
        assert!(i.apply(Action::Install, false).is_err());
        for _ in 0..2 {
            i.apply(Action::Install, true).unwrap()
        }
        fs::write(&i.target, "v2").unwrap();
        assert_eq!(i.state().unwrap(), "installed");
        let new = tmp.path().join("new cli");
        fs::rename(&i.target, &new).unwrap();
        i.target = new;
        assert_eq!(i.state().unwrap(), "moved");
        assert!(i.apply(Action::Install, true).is_err());
        for _ in 0..2 {
            i.apply(Action::Repair, true).unwrap()
        }
        assert_eq!(i.state().unwrap(), "installed");
        for _ in 0..2 {
            i.apply(Action::Remove, false).unwrap()
        }
        i.apply(Action::Install, true).unwrap();
        fs::remove_file(&i.command).unwrap();
        fs::write(&i.command, "unrelated").unwrap();
        for action in [Action::Install, Action::Repair, Action::Remove] {
            assert!(i.apply(action, true).is_err())
        }
        assert_eq!(fs::read_to_string(i.command).unwrap(), "unrelated");
        assert!(temporary(Path::new("/tmp/.mount_DataDan/bin/datadan-cli")));
    }
}
