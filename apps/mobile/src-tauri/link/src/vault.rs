use serde::{Deserialize, Serialize};

#[derive(Clone, PartialEq, Serialize, Deserialize)]
pub struct Pairing {
    pub address: String,
    pub name: String,
    pub token: String,
    #[serde(default)]
    pub notifications: bool,
}

impl std::fmt::Debug for Pairing {
    fn fmt(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        out.debug_struct("Pairing").field("address", &self.address).field("name", &self.name).finish_non_exhaustive()
    }
}

pub trait Vault: Send + Sync {
    fn read(&self) -> Result<Option<String>, String>;
    fn write(&self, secret: &str) -> Result<(), String>;
    fn clear(&self) -> Result<(), String>;
}

impl<V: Vault> Vault for std::sync::Arc<V> {
    fn read(&self) -> Result<Option<String>, String> {
        self.as_ref().read()
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        self.as_ref().write(secret)
    }

    fn clear(&self) -> Result<(), String> {
        self.as_ref().clear()
    }
}

#[derive(Default)]
pub struct MemoryVault(std::sync::Mutex<Option<String>>);

impl MemoryVault {
    fn held(&self) -> std::sync::MutexGuard<'_, Option<String>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

impl Vault for MemoryVault {
    fn read(&self) -> Result<Option<String>, String> {
        Ok(self.held().clone())
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        *self.held() = Some(secret.to_string());
        Ok(())
    }

    fn clear(&self) -> Result<(), String> {
        *self.held() = None;
        Ok(())
    }
}
