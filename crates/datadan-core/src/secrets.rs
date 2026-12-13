//! Secret storage. Passwords live only in the OS secure store (macOS Keychain,
//! Windows Credential Manager, Linux Secret Service) under service
//! `com.danzabrotski.datadan`, account `connection:<id>`.
//!
//! A [`Secret`] never prints its value (`Debug` shows `<redacted>`), is wiped
//! from memory on drop, and is never serialised.

use std::collections::HashMap;
use std::fmt;
use std::sync::Mutex;

use serde::{Deserialize, Deserializer};
use zeroize::Zeroizing;

use crate::error::{AppError, ErrorKind};

/// The keychain service name, equal to the bundle identifier.
pub const KEYCHAIN_SERVICE: &str = "com.danzabrotski.datadan";

/// A password or token. Only `expose` reveals it, at the point of use.
#[derive(Clone)]
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Secret(Zeroizing::new(value.into()))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("<redacted>")
    }
}

impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Secret::new)
    }
}

/// Where connection passwords are kept, by connection id. Implementations
/// may block (the OS keychain does), so async callers use `spawn_blocking`.
pub trait SecretStore: Send + Sync {
    /// The stored secret, or `None` when there is no entry.
    fn get(&self, connection_id: &str) -> Result<Option<Secret>, AppError>;
    /// Creates or replaces the entry.
    fn set(&self, connection_id: &str, secret: &Secret) -> Result<(), AppError>;
    /// Removes the entry; succeeds when there was none.
    fn delete(&self, connection_id: &str) -> Result<(), AppError>;
}

fn account(connection_id: &str) -> String {
    format!("connection:{connection_id}")
}

/// The OS secure store through the `keyring` crate.
pub struct KeyringSecretStore {
    service: String,
}

impl KeyringSecretStore {
    pub fn new(service: impl Into<String>) -> Self {
        KeyringSecretStore { service: service.into() }
    }

    fn entry(&self, connection_id: &str) -> Result<keyring::Entry, AppError> {
        keyring::Entry::new(&self.service, &account(connection_id))
            .map_err(|e| keychain_error("open the keychain entry", &e))
    }
}

const STORE_NAME: &str = if cfg!(target_os = "macos") {
    "macOS Keychain"
} else if cfg!(target_os = "windows") {
    "Windows Credential Manager"
} else {
    "system keyring (Secret Service)"
};

/// Keyring errors describe the platform failure; none of them include the secret.
fn keychain_error(action: &str, err: &keyring::Error) -> AppError {
    let reason = match err {
        keyring::Error::PlatformFailure(e) | keyring::Error::NoStorageAccess(e) => e.to_string(),
        keyring::Error::BadEncoding(_) => "the stored password is not valid UTF-8".to_owned(),
        other => other.to_string(),
    };
    AppError::new(
        ErrorKind::SecretStore,
        format!("DataDan couldn't {action} in the {STORE_NAME}."),
    )
    .with_detail(reason)
    .with_hint(format!(
        "Make sure the {STORE_NAME} is unlocked and that DataDan is allowed to use it, then try again."
    ))
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, connection_id: &str) -> Result<Option<Secret>, AppError> {
        match self.entry(connection_id)?.get_password() {
            Ok(value) => Ok(Some(Secret::new(value))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(keychain_error("read the saved password", &e)),
        }
    }

    fn set(&self, connection_id: &str, secret: &Secret) -> Result<(), AppError> {
        self.entry(connection_id)?
            .set_password(secret.expose())
            .map_err(|e| keychain_error("save the password", &e))
    }

    fn delete(&self, connection_id: &str) -> Result<(), AppError> {
        match self.entry(connection_id)?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(keychain_error("remove the saved password", &e)),
        }
    }
}

/// An in-memory store for tests and for running without a keychain.
#[derive(Default)]
pub struct MemorySecretStore {
    entries: Mutex<HashMap<String, Secret>>,
    fail: Mutex<bool>,
}

impl MemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn contains(&self, connection_id: &str) -> bool {
        self.entries.lock().unwrap().contains_key(&account(connection_id))
    }

    pub fn len(&self) -> usize {
        self.entries.lock().unwrap().len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Makes every call fail like a locked keychain (for tests).
    pub fn set_failing(&self, fail: bool) {
        *self.fail.lock().unwrap() = fail;
    }

    fn check(&self) -> Result<(), AppError> {
        if *self.fail.lock().unwrap() {
            Err(keychain_error(
                "use the keychain",
                &keyring::Error::NoStorageAccess("the store is locked".into()),
            ))
        } else {
            Ok(())
        }
    }
}

impl SecretStore for MemorySecretStore {
    fn get(&self, connection_id: &str) -> Result<Option<Secret>, AppError> {
        self.check()?;
        Ok(self.entries.lock().unwrap().get(&account(connection_id)).cloned())
    }

    fn set(&self, connection_id: &str, secret: &Secret) -> Result<(), AppError> {
        self.check()?;
        self.entries.lock().unwrap().insert(account(connection_id), secret.clone());
        Ok(())
    }

    fn delete(&self, connection_id: &str) -> Result<(), AppError> {
        self.check()?;
        self.entries.lock().unwrap().remove(&account(connection_id));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secret_debug_is_redacted() {
        let s = Secret::new("hunter2");
        assert_eq!(format!("{s:?}"), "<redacted>");
        assert_eq!(s.expose(), "hunter2");
    }

    #[test]
    fn memory_store_round_trip() {
        let store = MemorySecretStore::new();
        assert!(store.get("a").unwrap().is_none());
        store.set("a", &Secret::new("pw")).unwrap();
        assert_eq!(store.get("a").unwrap().unwrap().expose(), "pw");
        store.delete("a").unwrap();
        store.delete("a").unwrap();
        assert!(store.is_empty());
    }

    #[test]
    fn locked_store_reports_secret_store_kind_without_secret() {
        let store = MemorySecretStore::new();
        store.set_failing(true);
        let err = store.set("a", &Secret::new("hunter2")).unwrap_err();
        assert_eq!(err.kind, ErrorKind::SecretStore);
        assert!(!format!("{err:?}").contains("hunter2"));
        assert!(err.hint.is_some());
    }
}
