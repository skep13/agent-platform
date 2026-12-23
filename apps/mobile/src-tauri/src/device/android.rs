use crate::Shell;
use phone_link::vault::Vault;
use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    AppHandle, Manager, WebviewWindow, Wry,
};
use tauri_plugin_notification::NotificationExt;

const PACKAGE: &str = "com.skep13.annex.phone";
const CLASS: &str = "DevicePlugin";

pub struct DeviceVault(PluginHandle<Wry>);

struct Device(PluginHandle<Wry>);

#[derive(Serialize, Deserialize)]
struct Kept {
    secret: Option<String>,
}

#[derive(Deserialize)]
struct Nothing {}

fn call<T: serde::de::DeserializeOwned>(device: &PluginHandle<Wry>, command: &str, payload: impl Serialize) -> Result<T, String> {
    device.run_mobile_plugin(command, payload).map_err(|error| format!("The phone's key store did not answer: {error}"))
}

impl Vault for DeviceVault {
    fn read(&self) -> Result<Option<String>, String> {
        call::<Kept>(&self.0, "read", ()).map(|kept| kept.secret)
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        call::<Nothing>(&self.0, "write", Kept { secret: Some(secret.to_string()) }).map(|_| ())
    }

    fn clear(&self) -> Result<(), String> {
        call::<Nothing>(&self.0, "clear", ()).map(|_| ())
    }
}

pub fn init() -> TauriPlugin<Wry> {
    Builder::new("device")
        .setup(|app, api| {
            let device = api.register_android_plugin(PACKAGE, CLASS)?;
            app.manage(Device(device.clone()));
            app.manage(Shell::new(DeviceVault(device)));
            Ok(())
        })
        .build()
}

pub fn wipe_web_data(app: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
    app.notification().remove_all_active().map_err(|error| error.to_string())?;
    window.clear_all_browsing_data().map_err(|error| error.to_string())?;
    call::<Nothing>(&app.state::<Device>().0, "wipeWebData", ()).map(|_| ())
}

pub fn forget_way_back(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = call::<Nothing>(&app.state::<Device>().0, "forgetWayBack", ()) {
            eprintln!("The way back could not be removed: {error}");
        }
    });
}
