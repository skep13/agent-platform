#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use tauri::{Manager, WebviewWindow, WindowEvent};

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

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            if let Some(win) = app.get_webview_window("main") {
                fit(&win);
            }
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
