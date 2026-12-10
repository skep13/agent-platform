#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::{fs, process::Command};
use tauri::{window::Color, Manager, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_deep_link::DeepLinkExt;

const DEFAULT_HUB: &str = "http://127.0.0.1:8090";

/// Where the sign-in and the network live: TETHER_HUB_URL, else the first line of ~/.tether/hub-url, else this machine.
fn hub_url() -> Url {
    let from_env = std::env::var("TETHER_HUB_URL").ok();
    let from_file = std::env::var("HOME").ok().and_then(|h| fs::read_to_string(format!("{h}/.tether/hub-url")).ok());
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
/// system browser instead. The hub sends the browser back to tether://auth when it is done.
fn is_provider_start(hub: &Url, url: &Url) -> bool {
    url.host_str() == hub.host_str()
        && url.port_or_known_default() == hub.port_or_known_default()
        && matches!(url.path(), "/auth/google/start" | "/auth/github/start" | "/auth/apple/start" | "/auth/sso/start")
}

/// Turns a tether://auth?... link into the page that finishes signing in inside the app.
fn landing(hub: &Url, link: &Url) -> Option<Url> {
    if link.scheme() != "tether" || link.host_str() != Some("auth") {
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
    tauri::Builder::default()
        .plugin(tauri_plugin_deep_link::init())
        .setup(|app| {
            let hub = hub_url();
            let nav_hub = hub.clone();
            let win = WebviewWindowBuilder::new(app, "main", WebviewUrl::External(hub.clone()))
                .title("Tether")
                .inner_size(1280.0, 820.0)
                .min_inner_size(900.0, 600.0)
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
        .on_window_event(|window, event| {
            if let WindowEvent::Resized(_) = event {
                if let Some(win) = window.app_handle().get_webview_window(window.label()) {
                    fit(&win);
                }
            }
        })
        .run(tauri::generate_context!())
        .expect("Tether could not start");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hub() -> Url {
        Url::parse("http://127.0.0.1:8090").unwrap()
    }

    #[test]
    fn provider_buttons_open_the_browser_but_other_pages_stay() {
        assert!(is_provider_start(&hub(), &Url::parse("http://127.0.0.1:8090/auth/google/start").unwrap()));
        assert!(!is_provider_start(&hub(), &Url::parse("http://127.0.0.1:8090/room").unwrap()));
        assert!(!is_provider_start(&hub(), &Url::parse("http://evil.test/auth/google/start").unwrap()));
    }

    #[test]
    fn a_sign_in_link_lands_on_the_right_page() {
        let code = landing(&hub(), &Url::parse("tether://auth?code=abc123").unwrap()).unwrap();
        assert_eq!(code.as_str(), "http://127.0.0.1:8090/auth/handoff?code=abc123");
        let ticket = landing(&hub(), &Url::parse("tether://auth?ticket=t_9").unwrap()).unwrap();
        assert_eq!(ticket.as_str(), "http://127.0.0.1:8090/room#2fa=t_9");
        let error = landing(&hub(), &Url::parse("tether://auth?error=sign-in+was+cancelled").unwrap()).unwrap();
        assert_eq!(error.as_str(), "http://127.0.0.1:8090/room#auth-error=sign-in+was+cancelled");
        assert!(landing(&hub(), &Url::parse("https://evil.test/auth?code=x").unwrap()).is_none());
        assert!(landing(&hub(), &Url::parse("tether://other?code=x").unwrap()).is_none());
    }
}
