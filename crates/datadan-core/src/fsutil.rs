//! Small file helpers shared by the stores.

use std::fs;
use std::io::Write;
use std::path::Path;

use crate::error::AppError;

/// Writes `bytes` to `path` atomically: a temp file in the same directory,
/// flushed to disk, then renamed over the target.
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let dir = path
        .parent()
        .ok_or_else(|| AppError::storage(format!("{} has no parent folder.", path.display())))?;
    fs::create_dir_all(dir).map_err(|e| io_error("create the folder", dir, &e))?;
    let file_name = path.file_name().and_then(|n| n.to_str()).unwrap_or("data");
    let tmp = dir.join(format!(".{file_name}.{}.tmp", uuid::Uuid::new_v4().simple()));
    let result = (|| {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if let Err(e) = result {
        let _ = fs::remove_file(&tmp);
        return Err(io_error("write", path, &e));
    }
    Ok(())
}

/// A `storage` error naming the file and the OS reason.
pub fn io_error(action: &str, path: &Path, err: &std::io::Error) -> AppError {
    AppError::storage(format!("Couldn't {action} {}.", path.display())).with_detail(err.to_string())
}

/// A file name that is safe for any id: `[A-Za-z0-9_-]` kept, anything else hex-escaped.
pub fn safe_file_stem(id: &str) -> String {
    let mut out = String::with_capacity(id.len());
    for b in id.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' {
            out.push(b as char);
        } else {
            out.push_str(&format!("~{b:02x}"));
        }
    }
    if out.is_empty() { "~".to_owned() } else { out }
}

/// A stable lock file survives atomic replacements of both configuration files.
/// Desktop creates it during startup. CLI readers never create files or folders.
pub(crate) fn config_lock(dir: &Path, write: bool) -> Result<fs::File, AppError> {
    use std::time::{Duration, Instant};
    if write {
        fs::create_dir_all(dir).map_err(|e| io_error("create", dir, &e))?;
    }
    let path = dir.join("configuration.lock");
    let file = fs::OpenOptions::new()
        .read(true)
        .write(write)
        .create(write)
        .open(&path)
        .map_err(|e| io_error("open", &path, &e))?;
    let start = Instant::now();
    loop {
        match if write { file.try_lock() } else { file.try_lock_shared() } {
            Ok(()) => return Ok(file),
            Err(std::fs::TryLockError::WouldBlock) if start.elapsed() < Duration::from_secs(2) => {
                std::thread::sleep(Duration::from_millis(10))
            }
            Err(_) => return Err(AppError::storage("DataDan configuration is busy or inaccessible.")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_replaces_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested/file.json");
        atomic_write(&path, b"one").unwrap();
        atomic_write(&path, b"two").unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), "two");
        let leftovers: Vec<_> = fs::read_dir(path.parent().unwrap()).unwrap().collect();
        assert_eq!(leftovers.len(), 1);
    }

    #[test]
    fn file_stems_cannot_escape_the_folder() {
        assert_eq!(safe_file_stem("abc-123_X"), "abc-123_X");
        assert_eq!(safe_file_stem("../etc/passwd"), "~2e~2e~2fetc~2fpasswd");
        assert_eq!(safe_file_stem(""), "~");
    }
}
