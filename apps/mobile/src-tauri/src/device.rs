#[cfg(target_os = "android")]
mod android;
#[cfg(target_os = "ios")]
mod ios;

#[cfg(target_os = "android")]
pub use android::{forget_way_back, init, scanner, web_data, DeviceVault};
#[cfg(target_os = "ios")]
pub use ios::{forget_way_back, init, scanner, web_data, DeviceVault};
#[cfg(desktop)]
pub use trial::{forget_way_back, init, web_data, DeviceVault};
#[cfg(test)]
pub use trial::Rehearsal;

#[cfg(desktop)]
mod trial {
    use crate::{AppHandle, Runtime, Shell, WebviewWindow};
    use phone_link::wipe::WipeStep;
    use tauri::{
        plugin::{Builder, TauriPlugin},
        Manager,
    };

    pub type DeviceVault = std::sync::Arc<phone_link::vault::MemoryVault>;

    pub fn init() -> TauriPlugin<Runtime> {
        Builder::new("device")
            .setup(|app, _| {
                let vault = DeviceVault::default();
                #[cfg(test)]
                app.manage(Rehearsal { vault: vault.clone(), ..Default::default() });
                app.manage(Shell::new(vault));
                Ok(())
            })
            .build()
    }

    #[cfg(not(test))]
    pub fn web_data<'a>(_: &'a AppHandle, window: &'a WebviewWindow) -> Vec<WipeStep<'a>> {
        vec![WipeStep::new("the cookies, storage and cache of your core's pages", || window.clear_all_browsing_data().map_err(|error| error.to_string()))]
    }

    #[cfg(test)]
    #[derive(Default)]
    pub struct Rehearsal {
        pub vault: DeviceVault,
        pub fails: std::sync::atomic::AtomicBool,
        pub wipes: std::sync::atomic::AtomicUsize,
        pub ways_back_forgotten: std::sync::atomic::AtomicUsize,
    }

    #[cfg(test)]
    pub fn web_data<'a>(app: &'a AppHandle, _: &'a WebviewWindow) -> Vec<WipeStep<'a>> {
        use std::sync::atomic::Ordering::SeqCst;
        vec![WipeStep::new("the web data", || {
            let rehearsal = app.state::<Rehearsal>();
            rehearsal.wipes.fetch_add(1, SeqCst);
            if rehearsal.fails.load(SeqCst) { Err("it is stuck".into()) } else { Ok(()) }
        })]
    }

    #[cfg(not(test))]
    pub fn forget_way_back(_: &AppHandle) {}

    #[cfg(test)]
    pub fn forget_way_back(app: &AppHandle) {
        app.state::<Rehearsal>().ways_back_forgotten.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    }
}
