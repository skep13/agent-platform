const COMMANDS: &[&str] = &["open_phone", "dismiss_warning", "read_invitation", "pair_phone", "sign_out", "sign_in_again", "open_share_link", "notifications_on", "set_notifications", "notify_task"];
const ANDROID_SCANNER_COMMANDS: &[&str] = &["check_permissions", "request_permissions", "scan", "cancel"];

fn main() {
    let commands = tauri_build::AppManifest::new().commands(COMMANDS);
    let mut attributes = tauri_build::Attributes::new().app_manifest(commands);
    if std::env::var("CARGO_CFG_TARGET_OS").is_ok_and(|system| system == "android") {
        attributes = attributes.plugin("barcode-scanner", tauri_build::InlinedPlugin::new().commands(ANDROID_SCANNER_COMMANDS));
    }
    tauri_build::try_build(attributes).expect("the app's build step failed");
}
