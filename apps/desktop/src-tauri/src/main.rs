#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod core;

use std::{fs, process::Command, sync::{Mutex, MutexGuard, TryLockError}, thread};
use tauri::{
    image::Image,
    ipc::CapabilityBuilder,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    window::Color,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_deep_link::DeepLinkExt;
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

const DEFAULT_CORE: &str = "http://127.0.0.1:4400";

fn home_file(rel: &str) -> Option<String> {
    fs::read_to_string(core::home()?.join(rel)).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
}

/// Where Annex runs: ANNEX_SERVER, else the first line of ~/.annex/server-url, else this machine.
fn core_url() -> Url {
    let raw = std::env::var("ANNEX_SERVER").ok().filter(|s| !s.trim().is_empty()).or_else(|| home_file(".annex/server-url"));
    raw.and_then(|r| Url::parse(r.lines().next().unwrap_or("").trim()).ok()).unwrap_or_else(|| Url::parse(DEFAULT_CORE).unwrap())
}

/// The tokens there may be to sign in with, from the same places the annex command looks:
/// ANNEX_TOKEN, the copy `annex install` leaves for its owner, and the data folder of the config
/// the app writes.
fn tokens() -> Vec<String> {
    let given = std::env::var("ANNEX_TOKEN").ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
    let files = [".config/annex/owner-token", ".config/annex/token", ".annex/data/owner-token", ".annex/token", "agent-platform/data/owner-token"];
    given.into_iter().chain(files.into_iter().filter_map(home_file)).collect()
}

/// The core this app started, if it started one; stopped when the app quits.
#[derive(Default)]
struct Started(Mutex<Option<core::LocalCore>>);

/// Held while the app looks for or starts a core, so that two clicks never start two.
#[derive(Default)]
struct Connecting(Mutex<()>);

/// The place of the one search that may run at a time; None while another holds it.
fn only_one(place: &Mutex<()>) -> Option<MutexGuard<'_, ()>> {
    match place.try_lock() {
        Ok(held) => Some(held),
        Err(TryLockError::Poisoned(e)) => Some(e.into_inner()),
        Err(TryLockError::WouldBlock) => None,
    }
}

/// Origins of cores on other machines that were given notifications this run.
#[derive(Default)]
struct Trusted(Mutex<Vec<String>>);

/// The address pattern for a core's own pages, as a capability's remote URL. In a pattern a colon
/// starts a name, so the ones in an IPv6 address are escaped.
fn origin_pattern(url: &Url) -> Option<String> {
    let host = url.host_str()?.replace(':', "\\:");
    let port = url.port().map(|p| format!(":{p}")).unwrap_or_default();
    matches!(url.scheme(), "http" | "https").then(|| format!("{}://{host}{port}/*", url.scheme()))
}

/// The chat page of a core on another machine may show notifications too, like the one here.
/// Only the core the app was pointed at gets it, and nothing else is granted.
fn allow_notifications_from(app: &AppHandle, core: &Url) {
    let Some(pattern) = origin_pattern(core) else { return };
    let trusted = app.state::<Trusted>();
    let mut list = trusted.0.lock().unwrap();
    if list.contains(&pattern) {
        return;
    }
    let capability = CapabilityBuilder::new(format!("remote-core-{}", list.len()))
        .window("main")
        .remote(pattern.clone())
        .permission("notification:default");
    match app.add_capability(capability) {
        Ok(()) => list.push(pattern),
        Err(e) => eprintln!("notifications from {core} could not be allowed: {e}"),
    }
}

/// Tells the starting page what is happening. Text goes in as JSON, so it cannot break out.
fn tell(app: &AppHandle, kind: &str, text: &str) {
    if let Some(win) = app.get_webview_window("main") {
        let text = serde_json::to_string(text).unwrap_or_default();
        let _ = win.eval(&format!("window.say && window.say({}, {text})", serde_json::to_string(kind).unwrap_or_default()));
    }
}

fn go(app: &AppHandle, url: Url) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.navigate(url);
    }
}

/// Finds a core and opens the chat page on it. A core that already answers stays in charge.
/// Otherwise, for this machine, the bundled core is started (with a default config on first
/// launch). A core on another machine is never started from here.
fn connect(app: &AppHandle) {
    let connecting = app.state::<Connecting>();
    let Some(_place) = only_one(&connecting.0) else { return };
    let target = core::numeric_loopback(&core_url());
    let state = app.state::<Started>();
    {
        let mut started = state.0.lock().unwrap();
        if let Some(local) = started.as_mut() {
            if local.running() {
                let url = start_page(&local.url, local.token());
                drop(started);
                return go(app, url);
            }
            *started = None;
        }
    }
    // An https core can't be checked without TLS here; the page itself shows whether it loads.
    if !is_this_machine(&target) || target.scheme() != "http" {
        if target.scheme() == "http" && !core::core_answers(&target) {
            return tell(app, "problem", &format!("No core answers at {target}. Check that it is running and that this computer can reach it."));
        }
        allow_notifications_from(app, &target);
        return go(app, start_page(&target, None));
    }
    match core::look_at(&target) {
        core::Found::Core => return go(app, start_page(&target, core::known_token(&target, tokens()))),
        core::Found::Other => {
            let other_port = core::home().map(|h| format!(" To use another port instead, {}.", core::port_advice(&h))).unwrap_or_default();
            return tell(app, "problem", &format!("Something else is using {target}, or the core there is too busy to answer. Stop it and try again.{other_port}"));
        }
        core::Found::Nothing => {}
    }
    let exe_dir = std::env::current_exe().ok().and_then(|p| p.parent().map(|d| d.to_path_buf()));
    let resources = app.path().resource_dir().ok();
    let Some(bundle) = core::find_bundle(exe_dir.as_deref(), resources.as_deref()) else {
        return tell(app, "problem", &format!("No core is running at {target}, and this build has no core inside it. Start one with npm start in the repository, then reload."));
    };
    let Some(home) = core::home() else {
        return tell(app, "problem", "Your home folder could not be found, so there is nowhere to keep the core's settings.");
    };
    let port = target.port_or_known_default().unwrap_or(4400);
    let config = match core::ensure_config(&home, port) {
        Ok((path, _)) => path,
        Err(e) => return tell(app, "problem", &format!("The settings file could not be written: {e}")),
    };
    tell(app, "status", "Starting the core on this computer…");
    let log = home.join(".annex").join("logs").join("desktop-core.log");
    match core::LocalCore::start(&bundle, &config, &home, log.clone()) {
        Ok(local) => {
            let url = start_page(&local.url, local.token());
            *state.0.lock().unwrap() = Some(local);
            go(app, url);
        }
        Err(e) => {
            let why = match e {
                core::StartError::Spawn(e) => format!("it could not be started ({e})"),
                core::StartError::Exited(code) => {
                    let said = core::last_line(&log).unwrap_or_else(|| format!("exit code {}", code.map_or("none".into(), |c| c.to_string())));
                    let address = home.join(".annex").join("server-url");
                    format!("it stopped while starting ({said}). If a core already runs at another address, put that address in {}", address.display())
                }
                core::StartError::Timeout => "it did not start listening in time".into(),
            };
            tell(app, "problem", &format!("The core on this computer did not start: {why}. Its output is in {}.", log.display()));
        }
    }
}

fn connect_in_background(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || connect(&app));
}

/// The Retry button on the starting page.
#[tauri::command]
fn retry(app: AppHandle) {
    connect_in_background(&app);
}

/// Stops the core this app started. A core that was already running is left alone.
fn stop_started(app: &AppHandle) {
    if let Some(state) = app.try_state::<Started>() {
        if let Some(local) = state.0.lock().unwrap().take() {
            local.stop();
        }
    }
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
    // A hidden app has to be brought back itself before its window can take focus.
    #[cfg(target_os = "macos")]
    let _ = app.show();
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// ⌘⇧Space on a Mac, Ctrl+Shift+Space elsewhere: the same keys the tray menu shows
/// (CmdOrCtrl+Shift+Space).
fn shortcut() -> Shortcut {
    let main = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
    Shortcut::new(Some(main | Modifiers::SHIFT), Code::Space)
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
        && matches!(url.path(), "/auth/google/start" | "/auth/github/start" | "/auth/sso/start")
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
        .manage(Started::default())
        .manage(Trusted::default())
        .manage(Connecting::default())
        .invoke_handler(tauri::generate_handler![retry])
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
            let hub = hub_url();
            let nav_hub = hub.clone();
            // The starting page shows until a core answers; connect() then opens the chat page.
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("index.html".into()))
                .title("Oriel")
                // The page is titled with the name the owner gave their agent.
                .on_document_title_changed(|win, title| {
                    if !title.is_empty() {
                        let _ = win.set_title(&title);
                    }
                })
                .inner_size(1280.0, 820.0)
                .min_inner_size(720.0, 520.0)
                .background_color(Color(9, 9, 10, 255))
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
            let open = MenuItem::with_id(app, "show", "Open Oriel", true, Some("CmdOrCtrl+Shift+Space"))?;
            let reload = MenuItem::with_id(app, "reload", "Reload", true, None::<&str>)?;
            let quit = MenuItem::with_id(app, "quit", "Quit Oriel", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&open, &reload, &PredefinedMenuItem::separator(app)?, &quit])?;
            let mut tray = TrayIconBuilder::with_id("annex").tooltip("Oriel").menu(&menu).show_menu_on_left_click(true);
            // macOS: a one-colour bird the menu bar tints to suit light and dark. Elsewhere the
            // app icon, which stays visible on any taskbar.
            #[cfg(target_os = "macos")]
            {
                tray = tray.icon_templated(Image::from_bytes(include_bytes!("../icons/tray.png"))?);
            }
            #[cfg(not(target_os = "macos"))]
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.on_menu_event(move |app, event| match event.id.as_ref() {
                "show" => show(app),
                "reload" => {
                    connect_in_background(app);
                    show(app);
                }
                "quit" => app.exit(0),
                _ => {}
            })
            .build(app)?;

            // ⌘⇧Space (Ctrl+Shift+Space elsewhere) brings the window up from anywhere, or hides it.
            if let Err(e) = app.global_shortcut().register(shortcut()) {
                eprintln!("The Oriel shortcut is taken by another app: {e}");
            }

            connect_in_background(app.handle());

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
        .expect("Oriel could not start");
    app.run(|app, event| {
        // Clicking the Dock icon brings the window back.
        #[cfg(target_os = "macos")]
        if let RunEvent::Reopen { .. } = event {
            show(app);
        }
        // Quitting (the menu, ⌘Q, logging out) stops the core this app started.
        if let RunEvent::Exit = event {
            stop_started(app);
        }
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
    fn the_shortcut_matches_the_menu() {
        let keys = shortcut();
        assert_eq!(keys.key, Code::Space);
        let main = if cfg!(target_os = "macos") { Modifiers::SUPER } else { Modifiers::CONTROL };
        assert_eq!(keys.mods, main | Modifiers::SHIFT);
    }

    #[test]
    fn a_remote_core_is_trusted_by_its_own_origin_only() {
        assert_eq!(origin_pattern(&Url::parse("http://192.168.3.7:4400/").unwrap()).as_deref(), Some("http://192.168.3.7:4400/*"));
        assert_eq!(origin_pattern(&Url::parse("https://oriel.example.com/chat").unwrap()).as_deref(), Some("https://oriel.example.com/*"));
        assert_eq!(origin_pattern(&Url::parse("file:///etc/passwd").unwrap()), None);
    }

    #[test]
    fn only_one_search_for_a_core_runs_at_a_time() {
        let place = Mutex::new(());
        let first = only_one(&place);
        assert!(first.is_some());
        assert!(only_one(&place).is_none());
        drop(first);
        assert!(only_one(&place).is_some());
    }

    #[test]
    fn every_trusted_address_is_a_pattern_tauri_can_read() {
        for address in ["http://192.168.3.7:4400/", "https://oriel.example.com/chat", "http://[fd00::7]:4400/"] {
            let url = Url::parse(address).unwrap();
            if let Some(pattern) = origin_pattern(&url) {
                let read = pattern.parse::<tauri::utils::url::UrlPattern>();
                assert!(read.is_ok(), "{pattern}: {:?}", read.err());
                assert!(read.unwrap().test(&url), "{pattern} does not cover {address}");
            }
        }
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
