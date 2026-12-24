use crate::{allow_phone_page, assemble, device::Rehearsal, held, page_loaded, refuse_every_device, AppHandle, Runtime, Shell, WebviewWindow, WINDOW};
use phone_link::{address::CoreAddress, vault::Vault};
use serde_json::{json, Value};
use std::sync::atomic::Ordering::SeqCst;
use tauri::{
    ipc::{CallbackFn, InvokeBody},
    test::{get_ipc_response, mock_builder, INVOKE_KEY},
    webview::{InvokeRequest, PageLoadEvent, PermissionKind, PermissionResponse},
    App, Manager, Url,
};

const CORE: &str = "https://annex.example.com";
const PREVIEW: &str = "https://annex.example.com/api/previews/abc/index.html";
const REFUSED: &str = "only the phone page of the paired core may do this";
const HARMLESS_CALLS: [(&str, &str); 6] = [
    ("open_share_link", r#"{"link":"not a link"}"#),
    ("notifications_on", "{}"),
    ("set_notifications", r#"{"wanted":false}"#),
    ("notify_task", r#"{"notice":"approval"}"#),
    ("sign_in_again", "{}"),
    ("sign_out", "{}"),
];

struct PhoneApp(App<Runtime>);

impl PhoneApp {
    fn at_its_start_page() -> Self {
        let mut app = PhoneApp(assemble(mock_builder()).build(tauri::generate_context!()).unwrap());
        #[allow(deprecated)]
        app.0.run_iteration(|_, _| {});
        app.load();
        app.call("open_phone", json!({})).unwrap();
        app
    }

    fn at_the_phone_page() -> Self {
        let app = Self::at_its_start_page();
        let address = CoreAddress::read(CORE).unwrap();
        allow_phone_page(app.handle(), &app.shell(), &address).unwrap();
        *held(&app.shell().core) = Some(address);
        app.go_to(&format!("{CORE}/#phone"));
        app
    }

    fn handle(&self) -> &AppHandle {
        self.0.handle()
    }

    fn window(&self) -> WebviewWindow {
        self.0.get_webview_window(WINDOW).unwrap()
    }

    fn shell(&self) -> tauri::State<'_, Shell> {
        self.0.state()
    }

    fn rehearsal(&self) -> tauri::State<'_, Rehearsal> {
        self.0.state()
    }

    fn go_to(&self, url: &str) {
        self.window().navigate(Url::parse(url).unwrap()).unwrap();
        self.load();
    }

    fn load(&self) {
        for event in [PageLoadEvent::Started, PageLoadEvent::Finished] {
            page_loaded(&self.window(), event, &self.window().url().unwrap());
        }
    }

    fn ways_back_forgotten(&self) -> usize {
        self.rehearsal().ways_back_forgotten.swap(0, SeqCst)
    }

    fn key(&self) -> String {
        let script = self.shell().page_key.script_that_gives_it("mark").unwrap();
        script.split('"').nth(1).unwrap().to_string()
    }

    fn call(&self, command: &str, given: Value) -> Result<Value, String> {
        self.call_with_key(command, given, &self.key())
    }

    fn call_with_key(&self, command: &str, mut given: Value, key: &str) -> Result<Value, String> {
        given["page"] = json!(key);
        let request = InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: self.window().url().unwrap(),
            body: InvokeBody::Json(given),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        let answer = get_ipc_response(&self.window(), request);
        answer.map(|body| body.deserialize().unwrap()).map_err(|error| error.as_str().map(str::to_string).unwrap_or(error.to_string()))
    }

    fn is_at_its_start_page(&self) -> bool {
        held(&self.shell().start_page).as_ref() == Some(&self.window().url().unwrap())
    }
}

#[test]
fn the_phone_page_is_answered() {
    for (command, given) in HARMLESS_CALLS {
        let app = PhoneApp::at_the_phone_page();
        assert_ne!(app.call(command, serde_json::from_str(given).unwrap()).err().as_deref(), Some(REFUSED), "{command}");
    }
}

#[test]
fn another_page_of_the_core_is_refused_by_the_app_itself() {
    let app = PhoneApp::at_the_phone_page();
    for (command, given) in HARMLESS_CALLS {
        let request_from_the_top = InvokeRequest {
            cmd: command.into(),
            callback: CallbackFn(0),
            error: CallbackFn(1),
            url: Url::parse(&format!("{CORE}/")).unwrap(),
            body: InvokeBody::Json({
                let mut given: Value = serde_json::from_str(given).unwrap();
                given["page"] = json!(app.key());
                given
            }),
            headers: Default::default(),
            invoke_key: INVOKE_KEY.into(),
        };
        app.go_to(PREVIEW);
        assert_eq!(get_ipc_response(&app.window(), request_from_the_top).unwrap_err(), json!(REFUSED), "{command}");
        assert_eq!(app.rehearsal().wipes.load(SeqCst), 0);
    }
}

#[test]
fn a_frame_in_the_phone_page_has_no_key_and_is_refused() {
    let app = PhoneApp::at_the_phone_page();
    for (command, given) in HARMLESS_CALLS {
        for key in ["", "true", &"0".repeat(64)] {
            assert_eq!(app.call_with_key(command, serde_json::from_str(given).unwrap(), key).unwrap_err(), REFUSED, "{command}");
        }
    }
    assert_eq!(app.rehearsal().wipes.load(SeqCst), 0);
}

#[test]
fn the_first_page_needs_the_key_too() {
    let app = PhoneApp::at_its_start_page();
    for (command, given) in [("sign_out", json!({})), ("open_share_link", json!({ "link": "not a link" }))] {
        assert_eq!(app.call_with_key(command, given, "").unwrap_err(), REFUSED, "{command}");
    }
    assert_eq!(app.rehearsal().wipes.load(SeqCst), 0);
    assert_eq!(app.call("sign_out", json!({})), Ok(Value::Null));
}

#[test]
fn the_phone_page_may_not_pair_read_codes_or_use_a_plugin() {
    let app = PhoneApp::at_the_phone_page();
    for command in ["open_phone", "dismiss_warning", "read_invitation", "pair_phone", "plugin:opener|open_url", "plugin:notification|notify"] {
        let answer = app.call(command, json!({ "scanned": "x", "address": "x", "code": "x", "acceptsUnencrypted": true, "url": "https://a.example", "options": {} }));
        assert!(answer.unwrap_err().contains("not allowed"), "{command}");
    }
}

#[test]
fn signing_out_wipes_the_web_data_and_goes_back_to_the_first_page() {
    let app = PhoneApp::at_the_phone_page();
    assert_eq!(app.call("sign_out", json!({})), Ok(Value::Null));
    assert_eq!(app.rehearsal().wipes.load(SeqCst), 1);
    assert!(app.is_at_its_start_page());
    assert!(app.shell().core().is_none());
    assert_eq!(app.call("open_phone", json!({})).unwrap(), json!({ "state": "notPaired" }));
}

#[test]
fn the_first_page_says_what_could_not_be_wiped_until_it_is_wiped_or_dismissed() {
    let app = PhoneApp::at_the_phone_page();
    app.rehearsal().fails.store(true, SeqCst);
    app.call("sign_out", json!({})).unwrap();
    assert!(app.is_at_its_start_page());
    let opened = app.call("open_phone", json!({})).unwrap();
    assert_eq!(opened, json!({ "state": "leftBehind", "text": "This phone could not wipe the web data." }));
    assert_eq!(app.call("open_phone", json!({})).unwrap(), opened);
    app.load();
    assert_eq!(app.call("sign_out", json!({})).unwrap(), opened["text"]);
    assert_eq!(app.rehearsal().wipes.load(SeqCst), 2);
    assert_eq!(app.call("open_phone", json!({})).unwrap(), opened);
    app.call("dismiss_warning", json!({})).unwrap();
    assert_eq!(app.call("open_phone", json!({})).unwrap(), json!({ "state": "notPaired" }));
    app.call("sign_out", json!({})).unwrap();
    app.rehearsal().fails.store(false, SeqCst);
    assert_eq!(app.call("sign_out", json!({})).unwrap(), Value::Null);
    assert_eq!(app.call("open_phone", json!({})).unwrap(), json!({ "state": "notPaired" }));
}

#[test]
fn the_first_page_warns_of_a_token_that_may_still_work_until_it_is_dismissed() {
    let app = PhoneApp::at_its_start_page();
    app.rehearsal().vault.write("not a record").unwrap();
    let warning = app.call("sign_out", json!({})).unwrap();
    assert!(warning.as_str().unwrap().contains("may still be valid"));
    assert_eq!(app.call("sign_out", json!({})).unwrap(), warning);
    *held(&app.shell().sign_out_warning) = None;
    assert_eq!(app.call("open_phone", json!({})).unwrap(), json!({ "state": "leftBehind", "text": warning }));
    app.call("dismiss_warning", json!({})).unwrap();
    assert_eq!(app.call("open_phone", json!({})).unwrap(), json!({ "state": "notPaired" }));
}

#[test]
fn every_load_of_the_top_page_gets_a_new_key_and_ends_the_last_one() {
    let app = PhoneApp::at_the_phone_page();
    let first = app.key();
    assert_eq!(app.call_with_key("notifications_on", json!({}), &first).unwrap(), json!(false));
    app.load();
    assert_ne!(app.key(), first);
    assert_eq!(app.call_with_key("notifications_on", json!({}), &first).unwrap_err(), REFUSED);
    app.go_to(PREVIEW);
    let of_the_preview = app.key();
    app.go_to(&format!("{CORE}/#phone"));
    assert_eq!(app.call_with_key("notifications_on", json!({}), &of_the_preview).unwrap_err(), REFUSED);
}

#[test]
fn a_page_that_finished_loading_keeps_the_key_it_was_given_at_the_start() {
    let app = PhoneApp::at_the_phone_page();
    let given = app.key();
    page_loaded(&app.window(), PageLoadEvent::Finished, &app.window().url().unwrap());
    assert_eq!(app.key(), given);
}

#[test]
fn the_way_back_is_forgotten_on_the_phone_page_and_after_signing_out() {
    let app = PhoneApp::at_the_phone_page();
    assert!(app.ways_back_forgotten() > 0);
    app.go_to(PREVIEW);
    assert_eq!(app.ways_back_forgotten(), 0);
    app.go_to(&format!("{CORE}/#phone"));
    app.ways_back_forgotten();
    app.call("sign_out", json!({})).unwrap();
    app.load();
    assert!(app.is_at_its_start_page() && app.ways_back_forgotten() > 0);
}

#[test]
fn going_back_to_a_core_after_signing_out_leads_to_the_first_page() {
    let app = PhoneApp::at_the_phone_page();
    app.call("sign_out", json!({})).unwrap();
    for left in [format!("{CORE}/#phone"), PREVIEW.into()] {
        app.window().navigate(Url::parse(&left).unwrap()).unwrap();
        page_loaded(&app.window(), PageLoadEvent::Started, &Url::parse(&left).unwrap());
        assert!(app.is_at_its_start_page(), "{left}");
    }
}

#[test]
fn no_page_gets_the_camera_or_the_microphone() {
    let app = PhoneApp::at_its_start_page();
    for kind in [PermissionKind::Camera, PermissionKind::Microphone, PermissionKind::DisplayCapture, PermissionKind::Geolocation, PermissionKind::Other] {
        assert_eq!(refuse_every_device(app.window().as_ref().clone(), kind), PermissionResponse::Deny);
    }
}
