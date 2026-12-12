#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{fs, process::Command};
use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    window::Color,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const DEFAULT_CORE: &str = "http://127.0.0.1:9119"; // Hermes' dashboard

fn home_file(rel: &str) -> Option<String> {
    let home = std::env::var("HOME").ok()?;
    fs::read_to_string(format!("{home}/{rel}")).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Where Annex runs: ANNEX_SERVER, else the first line of ~/.annex/server-url, else this machine.
fn core_url() -> Url {
    let raw = std::env::var("ANNEX_SERVER").ok().filter(|s| !s.trim().is_empty()).or_else(|| home_file(".annex/server-url"));
    raw.and_then(|r| Url::parse(r.lines().next().unwrap_or("").trim()).ok()).unwrap_or_else(|| Url::parse(DEFAULT_CORE).unwrap())
}

/// A token to sign in with, from the same places the annex command looks.
#[allow(dead_code)]
fn token() -> Option<String> {
    std::env::var("ANNEX_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| home_file(".config/annex/token"))
        .or_else(|| home_file(".annex/token"))
        .or_else(|| home_file("agent-platform/data/owner-token"))
}

/// Only Annex on this machine gets the token read from this machine's files.
fn is_this_machine(url: &Url) -> bool {
    matches!(url.host_str(), Some("127.0.0.1") | Some("localhost") | Some("[::1]") | Some("::1"))
}

/// The chat page, signed in. The token rides in the fragment, which is never sent over the
/// network; the page trades it for a session cookie and removes it at once. Annex on another
/// machine shows its own sign-in page instead.
fn start_page(core: &Url, token: Option<String>) -> Url {
    let mut url = core.clone();
    if let Some(t) = token.filter(|_| is_this_machine(core)) {
        url.set_fragment(Some(&format!("login={t}")));
    }
    url
}

fn show(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

fn toggle(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        if win.is_visible().unwrap_or(false) && win.is_focused().unwrap_or(false) {
            let _ = win.hide();
        } else {
            show(app);
        }
    }
}

const DEFAULT_HUB: &str = "http://127.0.0.1:8090";

/// Where the sign-in and the network live: ANNEX_HUB_URL, else the first line of ~/.annex/hub-url, else this machine.
fn hub_url() -> Url {
    let from_env = std::env::var("ANNEX_HUB_URL").ok();
    let from_file = std::env::var("HOME").ok().and_then(|h| fs::read_to_string(format!("{h}/.annex/hub-url")).ok());
    let raw = from_env.or(from_file).map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    raw.and_then(|r| Url::parse(&r).ok()).unwrap_or_else(|| Url::parse(DEFAULT_HUB).unwrap())
}

/// Scales the page to the window, like zooming a browser: a big screen gets bigger text and
/// controls instead of a small page floating in the middle. 1280 x 800 is the size it is designed for.
fn fit(win: &WebviewWindow) {
    if let (Ok(size), Ok(scale)) = (win.inner_size(), win.scale_factor()) {
        let w = size.width as f64 / scale;
        let h = size.height as f64 / scale;
        let zoom = (w / 1280.0).min(h / 800.0).clamp(0.9, 1.5);
        let _ = win.set_zoom(zoom);
    }
}

fn open_in_browser(url: &str) {
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").arg(url).spawn();
    #[cfg(target_os = "linux")]
    let _ = Command::new("xdg-open").arg(url).spawn();
    #[cfg(target_os = "windows")]
    let _ = Command::new("rundll32").args(["url.dll,FileProtocolHandler", url]).spawn();
}

/// Google refuses to sign people in inside an embedded window, so a provider button opens the
/// system browser instead. The hub sends the browser back to annex://auth when it is done.
fn is_provider_start(hub: &Url, url: &Url) -> bool {
    url.host_str() == hub.host_str()
        && url.port_or_known_default() == hub.port_or_known_default()
        && matches!(url.path(), "/auth/google/start" | "/auth/github/start" | "/auth/apple/start" | "/auth/sso/start")
}

/// Turns an annex://auth?... link into the page that finishes signing in inside the app.
fn landing(hub: &Url, link: &Url) -> Option<Url> {
    if link.scheme() != "annex" || link.host_str() != Some("auth") {
        return None;
    }
    let mut target = hub.clone();
    for (key, value) in link.query_pairs() {
        match key.as_ref() {
            "code" => {
                target.set_path("/auth/handoff");
                target.query_pairs_mut().append_pair("code", &value);
                return Some(target);
            }
            "ticket" => {
                target.set_path("/room");
                target.set_fragment(Some(&format!("2fa={}", value)));
                return Some(target);
            }
            "error" => {
                let mut tmp = Url::parse("http://x/").ok()?;
                tmp.query_pairs_mut().append_pair("m", &value);
                target.set_path("/room");
                target.set_fragment(Some(&format!("auth-error={}", &tmp.query()?[2..])));
                return Some(target);
            }
            _ => {}
        }
    }
    None
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let core = core_url();
            let hub = hub_url();
            let nav_hub = hub.clone();
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(start_page(&core, None) /* Hermes signs in with its own username and password */))
                .title("Marina")
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 520.0)
                .background_color(Color(10, 11, 13, 255))
                .on_navigation(move |url| {
                    if is_provider_start(&nav_hub, url) {
                        let mut out = url.clone();
                        out.query_pairs_mut().append_pair("app", "1");
                        open_in_browser(out.as_str());
                        return false;
                    }
                    true
                })
                .build()?;
            fit(&win);

            // The menu bar icon: Annex keeps running when its window is closed.
            let open = MenuItem::with_id(app, "show", "Open Marina", true, Some("CmdOrCtrl+Shift+Space"))?;
            let reload = MenuItem::with_id(app, "reload", "Reload", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Marina", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &reload, &PredefinedMenuItem::separator(app)?, &quit])?;
            let reload_core = core.clone();
            let mut tray = TrayIconBuilder::with_id("annex").tooltip("Marina").menu(&menu).show_menu_on_left_click(true);
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(move |app, event| match event.id.as_ref() {
                "show" => show(app),
                "reload" => {
                    if let Some(win) = app.get_webview_window("main") {
                        let _ = win.navigate(start_page(&reload_core, None));
                        show(app);
                    }
                }
                "quit" => app.exit(0),
                _ => {}
            })
            .build(app)?;

            // ⌘⇧Space (Ctrl+Shift+Space elsewhere) brings Annex up from anywhere, or hides it.
            let shortcut = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::Space);
            if let Err(e) = app.global_shortcut().register(shortcut) {
                eprintln!("The Annex shortcut is taken by another app: {e}");
            }

            let handle = app.handle().clone();
            app.deep_link().on_open_url(move |event| {
                for link in event.urls() {
                    if let (Some(target), Some(win)) = (landing(&hub, &link), handle.get_webview_window("main")) {
                        let _ = win.navigate(target);
                        let _ = win.show();
                        let _ = win.set_focus();
                    }
                }
            });
            Ok(())
        })
        .on_page_load(|webview, _| {
            if let Some(win) = webview.app_handle().get_webview_window(webview.label()) {
                fit(&win);
            }
        })
        .on_window_event(|window, event| match event {
            WindowEvent::Resized(_) => {
                if let Some(win) = window.app_handle().get_webview_window(window.label()) {
                    fit(&win);
                }
            }
            // Closing hides the window; Annex keeps working and the menu bar icon brings it back.
            WindowEvent::CloseRequested { api, .. } => {
                api.prevent_close();
                let _ = window.hide();
            }
            _ => {}
        })
        .build(tauri::generate_context!())
        .expect("Annex could not start");
    app.run(|app, event| {
        // Clicking the Dock icon brings the window back.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            show(app);
        }
        let _ = (app, event);
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub() -> Url {
        Url::parse("http://127.0.0.1:8090").unwrap()
    }

    #[test]
    fn the_start_page_carries_the_token_only_in_the_fragment() {
        let core = Url::parse("http://127.0.0.1:4400").unwrap();
        let url = start_page(&core, Some("tok_1".into()));
        assert_eq!(url.as_str(), "http://127.0.0.1:4400/#login=tok_1");
        assert_eq!(url.query(), None);
        assert_eq!(start_page(&core, None).as_str(), "http://127.0.0.1:4400/");
    }

    #[test]
    fn another_machine_never_gets_this_machines_token() {
        let laptop = Url::parse("http://192.168.3.7:4400").unwrap();
        assert_eq!(start_page(&laptop, Some("tok_1".into())).as_str(), "http://192.168.3.7:4400/");
        let named = Url::parse("https://annex.example.com").unwrap();
        assert_eq!(start_page(&named, Some("tok_1".into())).fragment(), None);
        let local = Url::parse("http://localhost:4400").unwrap();
        assert_eq!(start_page(&local, Some("tok_1".into())).fragment(), Some("login=tok_1"));
    }

    #[test]
    fn provider_buttons_open_the_browser_but_other_pages_stay() {
        assert!(is_provider_start(&hub(), &Url::parse("http://127.0.0.1:8090/auth/google/start").unwrap()));
        assert!(!is_provider_start(&hub(), &Url::parse("http://127.0.0.1:8090/room").unwrap()));
        assert!(!is_provider_start(&hub(), &Url::parse("http://evil.test/auth/google/start").unwrap()));
    }

    #[test]
    fn a_sign_in_link_lands_on_the_right_page() {
        let code = landing(&hub(), &Url::parse("annex://auth?code=abc123").unwrap()).unwrap();
        assert_eq!(code.as_str(), "http://127.0.0.1:8090/auth/handoff?code=abc123");
        let ticket = landing(&hub(), &Url::parse("annex://auth?ticket=t_9").unwrap()).unwrap();
        assert_eq!(ticket.as_str(), "http://127.0.0.1:8090/room#2fa=t_9");
        let error = landing(&hub(), &Url::parse("annex://auth?error=sign-in+was+cancelled").unwrap()).unwrap();
        assert_eq!(error.as_str(), "http://127.0.0.1:8090/room#auth-error=sign-in+was+cancelled");
        assert!(landing(&hub(), &Url::parse("https://evil.test/auth?code=x").unwrap()).is_none());
        assert!(landing(&hub(), &Url::parse("annex://other?code=x").unwrap()).is_none());
    }
}
