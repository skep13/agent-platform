mod commands;
mod device;
#[cfg(test)]
mod tests;

use commands::go_to_start_page;
use device::DeviceVault;
use phone_link::{
    address::{is_own_page, travel, CoreAddress, Travel},
    page::{script_that_waits_for_a_key, PageKey},
    phone::Phone,
};
use std::sync::{Mutex, MutexGuard};
use tauri::{
    ipc::CapabilityBuilder,
    webview::{PageLoadEvent, PermissionKind, PermissionResponse},
    window::Color,
    Manager, Url, WebviewUrl, WebviewWindowBuilder,
};
use tauri_plugin_opener::OpenerExt;

#[cfg(not(test))]
type Runtime = tauri::Wry;
#[cfg(test)]
type Runtime = tauri::test::MockRuntime;
type AppHandle = tauri::AppHandle<Runtime>;
type WebviewWindow = tauri::WebviewWindow<Runtime>;

const WINDOW: &str = "main";
const BACKGROUND: Color = Color(9, 9, 10, 255);
const PAGE_KEY_NAME: &str = "__ANNEX_PHONE_APP__";
const PHONE_PAGE_PERMISSIONS: [&str; 6] = ["allow-sign-out", "allow-sign-in-again", "allow-open-share-link", "allow-notifications-on", "allow-set-notifications", "allow-notify-task"];

struct Shell {
    phone: Phone<DeviceVault>,
    start_page: Mutex<Option<Url>>,
    core: Mutex<Option<CoreAddress>>,
    allowed: Mutex<Vec<String>>,
    page_key: PageKey,
    sign_out_warning: Mutex<Option<String>>,
}

fn held<T>(place: &Mutex<T>) -> MutexGuard<'_, T> {
    place.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Shell {
    fn new(vault: DeviceVault) -> Self {
        Shell {
            phone: Phone::new(vault),
            start_page: Mutex::default(),
            core: Mutex::default(),
            allowed: Mutex::default(),
            page_key: PageKey::default(),
            sign_out_warning: Mutex::default(),
        }
    }

    fn core(&self) -> Option<CoreAddress> {
        held(&self.core).clone()
    }

    fn is_start_page(&self, url: &Url) -> bool {
        held(&self.start_page).as_ref().is_some_and(|start| start.scheme() == url.scheme() && start.host_str() == url.host_str() && start.port() == url.port())
    }

    fn is_phone_page(&self, url: &Url) -> bool {
        self.core().is_some_and(|core| core.is_phone_page(url))
    }

    fn is_of_a_core_signed_out_of(&self, url: &Url) -> bool {
        held(&self.start_page).is_some() && self.core().is_none() && !self.is_start_page(url)
    }
}

fn allow_phone_page(app: &AppHandle, shell: &Shell, core: &CoreAddress) -> Result<(), String> {
    let pattern = core.access_pattern();
    let mut allowed = held(&shell.allowed);
    if allowed.contains(&pattern) {
        return Ok(());
    }
    let page = CapabilityBuilder::new(format!("paired-core-{}", allowed.len())).window(WINDOW).local(false).remote(pattern.clone());
    let capability = PHONE_PAGE_PERMISSIONS.into_iter().fold(page, |capability, permission| capability.permission(permission));
    app.add_capability(capability).map_err(|error| format!("The app could not let the core's page in: {error}"))?;
    allowed.push(pattern);
    Ok(())
}

fn open_in_browser(app: &AppHandle, url: &Url) {
    let (app, url) = (app.clone(), url.to_string());
    std::thread::spawn(move || {
        if let Err(error) = app.opener().open_url(url, None::<&str>) {
            eprintln!("The browser could not be opened: {error}");
        }
    });
}

fn may_go_to(app: &AppHandle, url: &Url) -> bool {
    let core = app.try_state::<Shell>().and_then(|shell| shell.core());
    match travel(url, core.as_ref()) {
        Travel::Inside => true,
        Travel::Browser => {
            open_in_browser(app, url);
            false
        }
        Travel::Nowhere => false,
    }
}

fn page_loaded(window: &WebviewWindow, event: PageLoadEvent, url: &Url) {
    let shell = window.state::<Shell>();
    if is_own_page(url) {
        held(&shell.start_page).get_or_insert_with(|| url.clone());
    }
    if event == PageLoadEvent::Started {
        log_failure("make a key for this page", shell.page_key.renew());
        if shell.is_of_a_core_signed_out_of(url) {
            log_failure("leave the page of a core it signed out of", go_to_start_page(window, &shell));
        }
    }
    if !shell.is_start_page(url) && !shell.is_phone_page(url) {
        return;
    }
    if let Some(script) = shell.page_key.script_that_gives_it(PAGE_KEY_NAME) {
        log_failure("give this page its key", window.eval(script).map_err(|error| error.to_string()));
    }
    device::forget_way_back(window.app_handle());
}

fn log_failure(what: &str, result: Result<(), String>) {
    if let Err(why) = result {
        eprintln!("The app could not {what}: {why}");
    }
}

fn refuse_every_device(_: tauri::Webview<Runtime>, _: PermissionKind) -> PermissionResponse {
    PermissionResponse::Deny
}

fn assemble(builder: tauri::Builder<Runtime>) -> tauri::Builder<Runtime> {
    let builder = builder.plugin(tauri_plugin_notification::init()).plugin(tauri_plugin_opener::init()).plugin(device::init());
    #[cfg(mobile)]
    let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
    builder
        .invoke_handler(tauri::generate_handler![
            commands::open_phone,
            commands::dismiss_warning,
            commands::read_invitation,
            commands::pair_phone,
            commands::sign_out,
            commands::sign_in_again,
            commands::open_share_link,
            commands::notifications_on,
            commands::set_notifications,
            commands::notify_task
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("index.html".into()))
                .background_color(BACKGROUND)
                .initialization_script(script_that_waits_for_a_key(PAGE_KEY_NAME))
                .on_permission_request(refuse_every_device)
                .on_navigation(move |url| may_go_to(&handle, url))
                .on_page_load(|window, page| page_loaded(&window, page.event(), page.url()))
                .build()?;
            Ok(())
        })
}

#[cfg(not(test))]
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    assemble(tauri::Builder::default()).run(tauri::generate_context!()).expect("the app could not start");
}
