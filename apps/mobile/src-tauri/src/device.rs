#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod ios;

#[cfg(target_os = "android")]
pub use android::{forget_way_back, init, wipe_web_data, DeviceVault};
#[cfg(target_os = "ios")]
pub use ios::{forget_way_back, init, wipe_web_data, DeviceVault};
#[cfg(desktop)]
pub use trial::{forget_way_back, init, wipe_web_data, DeviceVault};

#[cfg(desktop)]
mod trial {
    use crate::Shell;
    use tauri::{
        plugin::{Builder, TauriPlugin},
        AppHandle, Manager, WebviewWindow, Wry,
    };

    pub type DeviceVault = phone_link::vault::MemoryVault;

    pub fn init() -> TauriPlugin<Wry> {
        Builder::new("device")
            .setup(|app, _| {
                app.manage(Shell::new(DeviceVault::default()));
                Ok(())
            })
            .build()
    }

    pub fn wipe_web_data(_: &AppHandle, window: &WebviewWindow) -> Result<(), String> {
        window.clear_all_browsing_data().map_err(|error| error.to_string())
    }

    pub fn forget_way_back(_: &AppHandle) {}
}
