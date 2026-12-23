use crate::{allow_phone_page, device, held, open_in_browser, AppHandle, Shell, WebviewWindow};
use phone_link::{
    address::{read_share_link, Invitation},
    phone::{Notice, Opening, TOKEN_MAY_STILL_WORK},
};
use serde::Serialize;
use tauri::State;
use tauri_plugin_notification::{NotificationExt, PermissionState};

const ONLY_THE_PHONE_PAGE: &str = "only the phone page of the paired core may do this";
const NOT_ALLOWED_BY_PHONE: &str = "Notifications are not allowed for this app. Allow them in the phone's settings and try again.";

#[derive(Serialize)]
#[serde(tag = "state", rename_all = "camelCase")]
pub enum Opened {
    NotPaired,
    Opening,
    LeftBehind { text: String },
    Problem { address: Option<String>, text: String },
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReadInvitation {
    address: String,
    code: String,
}

fn on_phone_page(window: &WebviewWindow, shell: &Shell, page: &str) -> Result<(), String> {
    if !shell.page_key.is(page) {
        return Err(ONLY_THE_PHONE_PAGE.into());
    }
    let url = window.url().map_err(|error| error.to_string())?;
    if shell.core().is_some_and(|core| core.is_phone_page(&url)) { Ok(()) } else { Err(ONLY_THE_PHONE_PAGE.into()) }
}

fn on_start_page(window: &WebviewWindow, shell: &Shell, page: &str) -> Result<bool, String> {
    if !shell.page_key.is(page) {
        return Ok(false);
    }
    let url = window.url().map_err(|error| error.to_string())?;
    Ok(held(&shell.start_page).as_ref().is_some_and(|start| start.scheme() == url.scheme() && start.host_str() == url.host_str() && start.port() == url.port()))
}

fn go_to_phone_page(app: &AppHandle, window: &WebviewWindow, shell: &Shell) -> Result<Opened, String> {
    match shell.phone.open() {
        Opening::NotPaired => Ok(Opened::NotPaired),
        Opening::TokenMayStillWork => Ok(Opened::LeftBehind { text: TOKEN_MAY_STILL_WORK.into() }),
        Opening::Problem { address, text } => Ok(Opened::Problem { address, text }),
        Opening::Page { address, url } => {
            allow_phone_page(app, shell, &address)?;
            *held(&shell.core) = Some(address);
            window.navigate(url).map_err(|error| error.to_string())?;
            Ok(Opened::Opening)
        }
    }
}

fn go_to_start_page(window: &WebviewWindow, shell: &Shell) -> Result<(), String> {
    let start = held(&shell.start_page).clone().ok_or("the app's first page is not known")?;
    window.navigate(start).map_err(|error| error.to_string())
}

#[tauri::command(async)]
pub fn open_phone(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>) -> Result<Opened, String> {
    let here = window.url().map_err(|error| error.to_string())?;
    held(&shell.start_page).get_or_insert(here);
    if let Some(text) = held(&shell.sign_out_warning).clone() {
        return Ok(Opened::LeftBehind { text });
    }
    go_to_phone_page(&app, &window, &shell)
}

#[tauri::command(async)]
pub fn dismiss_warning(shell: State<'_, Shell>) -> Result<(), String> {
    shell.phone.dismiss_warning()?;
    *held(&shell.sign_out_warning) = None;
    Ok(())
}

#[tauri::command]
pub fn read_invitation(scanned: String) -> Result<ReadInvitation, String> {
    let read = Invitation::read(&scanned)?;
    Ok(ReadInvitation { address: read.address.origin(), code: read.code })
}

#[tauri::command(async)]
pub fn pair_phone(shell: State<'_, Shell>, address: String, code: String, accepts_unencrypted: bool) -> Result<(), String> {
    shell.phone.pair(&address, &code, accepts_unencrypted)
}

#[tauri::command(async)]
pub fn sign_out(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, page: String) -> Result<Option<String>, String> {
    let is_on_start_page = on_start_page(&window, &shell, &page)?;
    if !is_on_start_page {
        on_phone_page(&window, &shell, &page)?;
    }
    *held(&shell.core) = None;
    let warning = shell.phone.sign_out(device::web_data(&app, &window)).warning();
    held(&shell.sign_out_warning).clone_from(&warning);
    if !is_on_start_page {
        go_to_start_page(&window, &shell)?;
    }
    Ok(warning)
}

#[tauri::command(async)]
pub fn sign_in_again(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, page: String) -> Result<(), String> {
    on_phone_page(&window, &shell, &page)?;
    match go_to_phone_page(&app, &window, &shell)? {
        Opened::Opening => Ok(()),
        Opened::NotPaired | Opened::LeftBehind { .. } | Opened::Problem { .. } => go_to_start_page(&window, &shell),
    }
}

#[tauri::command(async)]
pub fn open_share_link(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, page: String, link: String) -> Result<(), String> {
    if !on_start_page(&window, &shell, &page)? {
        on_phone_page(&window, &shell, &page)?;
    }
    open_in_browser(&app, &read_share_link(&link)?);
    Ok(())
}

fn is_allowed_by_phone(state: PermissionState) -> bool {
    state == PermissionState::Granted
}

#[tauri::command(async)]
pub fn notifications_on(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, page: String) -> Result<bool, String> {
    on_phone_page(&window, &shell, &page)?;
    let state = app.notification().permission_state().map_err(|error| error.to_string())?;
    Ok(shell.phone.wants_notifications() && is_allowed_by_phone(state))
}

#[tauri::command(async)]
pub fn set_notifications(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, page: String, wanted: bool) -> Result<(), String> {
    on_phone_page(&window, &shell, &page)?;
    if wanted {
        let state = app.notification().request_permission().map_err(|error| error.to_string())?;
        if !is_allowed_by_phone(state) {
            return Err(NOT_ALLOWED_BY_PHONE.into());
        }
    }
    shell.phone.set_notifications(wanted)
}

#[tauri::command(async)]
pub fn notify_task(app: AppHandle, window: WebviewWindow, shell: State<'_, Shell>, page: String, notice: Notice) -> Result<(), String> {
    on_phone_page(&window, &shell, &page)?;
    if !shell.phone.wants_notifications() {
        return Ok(());
    }
    let title = app.config().product_name.clone().unwrap_or_default();
    app.notification().builder().title(title).body(notice.text()).show().map_err(|error| error.to_string())
}
