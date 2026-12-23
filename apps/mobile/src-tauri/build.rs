const COMMANDS: &[&str] = &["open_phone", "dismiss_warning", "read_invitation", "pair_phone", "sign_out", "sign_in_again", "open_share_link", "notifications_on", "set_notifications", "notify_task"];

fn main() {
    let commands = tauri_build::AppManifest::new().commands(COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(commands)).expect("the app's build step failed");
}
