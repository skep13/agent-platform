use crate::{AppHandle, Runtime, Shell, WebviewWindow};
use phone_link::{vault::Vault, wipe::WipeStep};
use serde::{Deserialize, Serialize};
use tauri::{
    plugin::{Builder, PluginHandle, TauriPlugin},
    Manager,
};
use tauri_plugin_notification::NotificationExt;

const PACKAGE: &str = "com.skep13.annex.phone";
const CLASS: &str = "DevicePlugin";
const SCANNER_CLASS: &str = "ScannerPlugin";

pub struct DeviceVault(PluginHandle<Runtime>);

struct Device(PluginHandle<Runtime>);

#[derive(Serialize, Deserialize)]
struct Kept {
    secret: Option<String>,
}

#[derive(Deserialize)]
struct Nothing {}

fn call<T: serde::de::DeserializeOwned>(device: &PluginHandle<Runtime>, command: &str, payload: impl Serialize) -> Result<T, String> {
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

pub fn init() -> TauriPlugin<Runtime> {
    Builder::new("device")
        .setup(|app, api| {
            let device = api.register_android_plugin(PACKAGE, CLASS)?;
            app.manage(Device(device.clone()));
            app.manage(Shell::new(DeviceVault(device)));
            Ok(())
        })
        .build()
}

pub fn scanner() -> TauriPlugin<Runtime> {
    Builder::new("barcode-scanner")
        .setup(|_, api| {
            api.register_android_plugin(PACKAGE, SCANNER_CLASS)?;
            Ok(())
        })
        .build()
}

pub fn web_data<'a>(app: &'a AppHandle, _: &'a WebviewWindow) -> Vec<WipeStep<'a>> {
    vec![
        WipeStep::new("the cookies and storage of your core's pages", || call::<Nothing>(&app.state::<Device>().0, "wipeWebData", ()).map(|_| ())),
        WipeStep::new("the cache of the web view", || call::<Nothing>(&app.state::<Device>().0, "wipeCache", ()).map(|_| ())),
        WipeStep::new("the notifications on show", || app.notification().remove_active(Vec::new()).map_err(|error| error.to_string())),
    ]
}

pub fn forget_way_back(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        if let Err(error) = call::<Nothing>(&app.state::<Device>().0, "forgetWayBack", ()) {
            eprintln!("The way back could not be removed: {error}");
        }
    });
}
