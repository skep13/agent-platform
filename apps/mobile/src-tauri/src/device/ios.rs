use crate::Shell;
use phone_link::vault::Vault;
use security_framework::{
    access_control::{ProtectionMode, SecAccessControl},
    base::Error,
    passwords::{delete_generic_password, get_generic_password, set_generic_password_options, PasswordOptions},
};
use tauri::{
    plugin::{Builder, TauriPlugin},
    AppHandle, Manager, WebviewWindow, Wry,
};
use tauri_plugin_notification::NotificationExt;

const SERVICE: &str = "com.skep13.annex.phone";
const ACCOUNT: &str = "paired-core";
const NOT_FOUND: i32 = -25300;
const NO_EXTRA_CONDITIONS: usize = 0;

pub struct DeviceVault;

fn unless_missing<T>(result: Result<T, Error>) -> Result<Option<T>, String> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(error) if error.code() == NOT_FOUND => Ok(None),
        Err(error) => Err(format!("The Keychain did not answer: {error}")),
    }
}

impl Vault for DeviceVault {
    fn read(&self) -> Result<Option<String>, String> {
        let kept = unless_missing(get_generic_password(SERVICE, ACCOUNT))?;
        Ok(kept.map(|bytes| String::from_utf8_lossy(&bytes).into_owned()))
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        self.clear()?;
        let failed = |error: Error| format!("The Keychain could not keep the phone's token: {error}");
        let mut options = PasswordOptions::new_generic_password(SERVICE, ACCOUNT);
        options.set_access_control(SecAccessControl::create_with_protection(Some(ProtectionMode::AccessibleWhenUnlockedThisDeviceOnly), NO_EXTRA_CONDITIONS as _).map_err(failed)?);
        set_generic_password_options(secret.as_bytes(), options).map_err(failed)
    }

    fn clear(&self) -> Result<(), String> {
        unless_missing(delete_generic_password(SERVICE, ACCOUNT)).map(|_| ())
    }
}

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("device")
        .setup(|app, _| {
            app.manage(Shell::new(DeviceVault));
            Ok(())
        })
        .build()
}

pub fn wipe_web_data(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    app.notification().remove_all_active().map_err(|error| error.to_string())?;
    window.clear_all_browsing_data().map_err(|error| error.to_string())
}

pub fn forget_way_back(_: &AppHandle) {}
