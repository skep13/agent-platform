use crate::{
    address::{read_share_link, travel, CoreAddress, Invitation, Travel},
    core::CoreClient,
    page::{script_that_waits_for_a_key, PageKey},
    phone::{Notice, Opening, Phone, Token},
    vault::{MemoryVault, Pairing, Vault},
    wipe::WipeStep,
};
use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use std::{
    io::{Read, Write},
    net::{SocketAddr, TcpListener, TcpStream},
    sync::{
        atomic::{AtomicBool, Ordering::SeqCst},
        Arc, Mutex,
    },
    thread,
    time::Duration,
};
use ureq::{
    config::Config,
    http::Uri,
    unversioned::{
        resolver::{ResolvedSocketAddrs, Resolver},
        transport::NextTimeout,
    },
};
use url::Url;

const HOME: &str = "http://192.168.1.20:4400";
const CODE: &str = "ABCDE-FGHJK";
const TOKEN: &str = "0123456789012345678901234567890123456789abc";

#[derive(Debug)]
struct Always(SocketAddr);

impl Resolver for Always {
    fn resolve(&self, _: &Uri, _: &Config, _: NextTimeout) -> Result<ResolvedSocketAddrs, ureq::Error> {
        let mut found = self.empty();
        found.push(self.0);
        Ok(found)
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Core,
    CoreThatForgot,
    Impostor,
    Redirecting,
    Talkative,
    OddToken,
}

struct FakeCore {
    address: SocketAddr,
    seen: Arc<Mutex<Vec<String>>>,
}

fn seal(token: &str, label: &str, nonce: &str) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(&Sha256::digest(token.as_bytes())).unwrap();
    mac.update(format!("{label}\n{nonce}\n192.168.1.20\n4400").as_bytes());
    mac.finalize().into_bytes().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn answer_to(kind: Kind, request: &str) -> (u16, String) {
    let knows_token = request.to_lowercase().contains(&format!("authorization: bearer {TOKEN}")) && kind != Kind::CoreThatForgot;
    let line = request.lines().next().unwrap_or_default();
    if kind == Kind::Redirecting {
        return (302, String::new());
    }
    if kind == Kind::Talkative {
        return (200, format!("\"{}\"", "x".repeat(300 * 1024)));
    }
    if kind == Kind::OddToken {
        return (201, format!(r#"{{"name":"phone","token":"{TOKEN}&view=other"}}"#));
    }
    if line.starts_with("POST /api/pair ") {
        let is_right = request.contains(CODE);
        return if is_right { (201, format!(r#"{{"name":"phone","token":"{TOKEN}"}}"#)) } else { (403, r#"{"error":"that code is wrong"}"#.into()) };
    }
    if line.starts_with("GET /api/core-proof") {
        let part = |name: &str| line.split(&format!("{name}=")).nth(1).unwrap_or_default().chars().take(64).collect::<String>();
        let is_claim_right = part("claim") == seal(TOKEN, "claim", &part("nonce"));
        let secret = if kind == Kind::Impostor { "a guess" } else { TOKEN };
        let proves = kind == Kind::Impostor || (kind == Kind::Core && is_claim_right);
        return if proves { (200, format!(r#"{{"proof":"{}"}}"#, seal(secret, "core", &part("nonce")))) } else { (404, "{}".into()) };
    }
    if !knows_token {
        return (401, r#"{"error":"invalid token"}"#.into());
    }
    (200, r#"{"auth":"token","revoked":"phone"}"#.into())
}

fn read_request(stream: &mut TcpStream) -> String {
    let mut text = String::new();
    let mut part = [0u8; 4096];
    loop {
        let read = stream.read(&mut part).unwrap_or(0);
        text.push_str(&String::from_utf8_lossy(&part[..read]));
        let Some((head, body)) = text.split_once("\r\n\r\n") else {
            if read == 0 { return text } else { continue }
        };
        let wanted = head.to_lowercase().lines().find_map(|line| line.strip_prefix("content-length: ").and_then(|length| length.parse().ok())).unwrap_or(0);
        if read == 0 || body.len() >= wanted {
            return text;
        }
    }
}

impl FakeCore {
    fn start(kind: Kind) -> FakeCore {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let log = seen.clone();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                stream.set_read_timeout(Some(Duration::from_millis(500))).unwrap();
                let request = read_request(&mut stream);
                let (status, body) = answer_to(kind, &request);
                log.lock().unwrap().push(request);
                let _ = write!(stream, "HTTP/1.1 {status} X\r\nlocation: http://192.168.1.20:4400/elsewhere\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}", body.len());
            }
        });
        FakeCore { address, seen }
    }

    fn phone(&self) -> Phone<MemoryVault> {
        Phone::with_client(MemoryVault::default(), CoreClient::that_finds(Always(self.address)))
    }

    fn kept_entry(&self, address: &str) -> MemoryVault {
        let vault = MemoryVault::default();
        vault.write(&serde_json::to_string(&Pairing { address: address.into(), name: "phone".into(), token: TOKEN.into(), notifications: false }).unwrap()).unwrap();
        vault
    }

    fn paired_phone(&self, address: &str) -> Phone<MemoryVault> {
        Phone::with_client(self.kept_entry(address), CoreClient::that_finds(Always(self.address)))
    }

    fn requests(&self) -> Vec<String> {
        self.seen.lock().unwrap().clone()
    }

    fn heard_token(&self) -> bool {
        self.requests().iter().any(|request| request.contains(TOKEN))
    }
}

fn problem(opening: Opening) -> String {
    match opening {
        Opening::Problem { text, .. } => text,
        other => panic!("expected a problem, got {other:?}"),
    }
}

#[test]
fn http_is_only_for_private_addresses() {
    let listed: serde_json::Value = serde_json::from_str(include_str!("../tests/addresses.json")).unwrap();
    let hosts = |key: &str| listed[key].as_array().unwrap().iter().map(|host| host.as_str().unwrap().to_string()).collect::<Vec<_>>();
    for host in hosts("home") {
        let address = CoreAddress::read(&format!("http://{host}:4400")).unwrap_or_else(|why| panic!("{host}: {why}"));
        assert!(!address.is_encrypted());
        assert_eq!(CoreAddress::read(&format!("{host}:4400")).unwrap(), address);
    }
    for host in hosts("elsewhere") {
        assert!(CoreAddress::read(&format!("http://{host}:4400")).is_err(), "{host}");
        assert!(CoreAddress::read(&format!("{host}:4400")).map_or(true, |address| address.is_encrypted()), "{host}");
    }
}

#[test]
fn an_address_is_an_origin_on_another_machine() {
    assert_eq!(CoreAddress::read(" Annex.Example.com ").unwrap().origin(), "https://annex.example.com");
    assert_eq!(CoreAddress::read("https://annex.example.com:443/").unwrap().origin(), "https://annex.example.com");
    for typed in ["", "https://", "ftp://annex.example.com", "javascript:alert(1)", "https://me:pw@annex.example.com", "https://annex.example.com/chat", "https://annex.example.com/?a=1", "https://annex.example.com/#x", "https://localhost", "https://a.localhost", "https://localhost.", "https://127.0.0.1", "https://[::1]", "https://0.0.0.0", "http://2130706433"] {
        assert!(CoreAddress::read(typed).is_err(), "{typed}");
    }
}

#[test]
fn an_invitation_is_read_from_the_code_the_core_shows() {
    let read = Invitation::read("annex://pair?address=https%3A%2F%2Fannex.example.com&code=ABCDE-FGHJK").unwrap();
    assert_eq!((read.address.origin().as_str(), read.code.as_str()), ("https://annex.example.com", CODE));
    for scanned in ["https://annex.example.com", "annex://auth?code=1", "annex://pair?code=ABCDE-FGHJK", "annex://pair?address=https%3A%2F%2Fannex.example.com", "annex://pair?address=http%3A%2F%2Fannex.example.com&code=A", "WIFI:S:home;;", ""] {
        assert!(Invitation::read(scanned).is_err(), "{scanned}");
    }
}

#[test]
fn a_share_link_has_one_shape() {
    let link = format!("https://annex.example.com/api/shared/{TOKEN}");
    assert_eq!(read_share_link(&link).unwrap().as_str(), link);
    assert!(read_share_link(&format!("{HOME}/api/shared/{TOKEN}")).is_ok());
    let wrong = ["javascript:alert(1)".to_string(), "https://annex.example.com/".into(), format!("{link}x"), format!("{link}?a=1"), format!("{link}#a"), format!("https://annex.example.com/x/../api/shared/{}", &TOKEN[1..]), format!("http://annex.example.com/api/shared/{TOKEN}"), format!("https://me@annex.example.com/api/shared/{TOKEN}"), format!("intent://x/api/shared/{TOKEN}")];
    for typed in wrong {
        assert!(read_share_link(&typed).is_err(), "{typed}");
    }
}

#[test]
fn only_the_paired_address_opens_inside_the_app() {
    let core = CoreAddress::read(HOME).unwrap();
    let go = |to: &str| travel(&Url::parse(to).unwrap(), Some(&core));
    assert_eq!(go("http://192.168.1.20:4400/#phone"), Travel::Inside);
    assert_eq!(go("tauri://localhost/index.html"), Travel::Inside);
    assert_eq!(go("http://tauri.localhost/"), Travel::Inside);
    assert_eq!(go("https://github.com/x/y/pull/1"), Travel::Browser);
    for to in ["http://192.168.1.20:4401/", "http://192.168.1.21:4400/", "http://example.com/", "file:///etc/passwd", "javascript:alert(1)", "intent://scan/#Intent;end", "data:text/html,x", "https://me:pw@example.com/"] {
        assert_eq!(go(to), Travel::Nowhere, "{to}");
    }
    assert_eq!(travel(&Url::parse("http://192.168.1.20:4400/").unwrap(), None), Travel::Nowhere);
}

#[test]
fn native_functions_answer_the_phone_page_and_no_other_page_of_the_core() {
    let core = CoreAddress::read(HOME).unwrap();
    let is_phone_page = |url: &str| core.is_phone_page(&Url::parse(url).unwrap());
    assert!(is_phone_page("http://192.168.1.20:4400/#phone/ask"));
    for url in ["http://192.168.1.20:4400/api/previews/abc/index.html", "http://192.168.1.20:4400/api/shared/abc", "http://192.168.1.20/", "https://192.168.1.20:4400/", "http://192.168.1.20.evil.example:4400/"] {
        assert!(!is_phone_page(url), "{url}");
    }
    assert_eq!(CoreAddress::read("http://[fd00::5]:4400").unwrap().access_pattern(), "http://[fd00\\:\\:5]:4400/");
}

#[test]
fn pairing_keeps_the_token_and_opens_signed_in() {
    let core = FakeCore::start(Kind::Core);
    let phone = core.phone();
    assert_eq!(phone.open(), Opening::NotPaired);
    phone.pair(HOME, CODE, true).unwrap();
    assert!(!phone.wants_notifications());
    match phone.open() {
        Opening::Page { url, .. } => assert_eq!(url.as_str(), format!("{HOME}/#login={TOKEN}&view=phone")),
        other => panic!("{other:?}"),
    }
    assert!(phone.pair(HOME, CODE, true).unwrap_err().contains("already paired"));
    assert!(!format!("{:?}", phone.pairing().unwrap()).contains(TOKEN));
}

#[test]
fn an_unencrypted_address_needs_a_yes_before_anything_is_sent() {
    let core = FakeCore::start(Kind::Core);
    let phone = core.phone();
    assert!(phone.pair(HOME, CODE, false).unwrap_err().contains("not encrypted"));
    assert!(phone.pair("http://annex.example.com", CODE, true).unwrap_err().contains("https"));
    assert!(core.requests().is_empty());
    assert_eq!(phone.pairing().unwrap(), None);
}

struct FullVault;

impl Vault for FullVault {
    fn read(&self) -> Result<Option<String>, String> {
        Ok(None)
    }

    fn write(&self, _: &str) -> Result<(), String> {
        Err("no room".into())
    }

    fn clear(&self) -> Result<(), String> {
        Ok(())
    }
}

#[test]
fn a_token_the_phone_could_not_keep_is_ended_at_the_core() {
    let core = FakeCore::start(Kind::Core);
    let phone = Phone::with_client(FullVault, CoreClient::that_finds(Always(core.address)));
    assert_eq!(phone.pair(HOME, CODE, true).unwrap_err(), "no room");
    assert!(core.requests().last().unwrap().starts_with("POST /api/unpair "));
}

#[test]
fn a_token_that_would_not_fit_in_the_address_is_refused() {
    let core = FakeCore::start(Kind::OddToken);
    let phone = core.phone();
    assert!(phone.pair(HOME, CODE, true).unwrap_err().contains("not as a core"));
    assert_eq!(phone.pairing().unwrap(), None);
}

#[test]
fn a_wrong_code_keeps_nothing() {
    let core = FakeCore::start(Kind::Core);
    let phone = core.phone();
    assert_eq!(phone.pair(HOME, "00000-00000", true).unwrap_err(), "that code is wrong");
    assert_eq!(phone.open(), Opening::NotPaired);
}

#[test]
fn https_is_never_spoken_as_plain_http() {
    let core = FakeCore::start(Kind::Core);
    let phone = core.paired_phone("https://annex.example.com");
    problem(phone.open());
    assert!(!core.heard_token());
    assert!(core.phone().pair("https://annex.example.com", CODE, true).is_err());
    assert!(!core.requests().iter().any(|request| request.contains(CODE)));
}

#[test]
fn a_token_is_not_sent_to_something_that_only_took_the_address() {
    for kind in [Kind::Impostor, Kind::CoreThatForgot] {
        let core = FakeCore::start(kind);
        let phone = core.paired_phone(HOME);
        assert!(problem(phone.open()).contains("could not prove"));
        assert_eq!(phone.sign_out(Vec::new()).token, Token::MayStillWork);
        assert_eq!(core.requests().len(), 2);
        assert!(!core.heard_token());
    }
}

#[test]
fn redirects_are_not_followed_and_long_answers_are_cut_off() {
    let redirecting = FakeCore::start(Kind::Redirecting);
    problem(redirecting.paired_phone(HOME).open());
    assert_eq!(redirecting.requests().len(), 1);
    let talkative = FakeCore::start(Kind::Talkative);
    assert!(problem(talkative.paired_phone(HOME).open()).contains("not as a core"));
}

#[test]
fn signing_out_wipes_the_phone_and_ends_its_token() {
    let core = FakeCore::start(Kind::Core);
    let phone = core.paired_phone(HOME);
    phone.set_notifications(true).unwrap();
    assert!(phone.wants_notifications());
    let done = phone.sign_out(Vec::new());
    assert_eq!(done.token, Token::Ended);
    assert_eq!(done.warning(), None);
    assert_eq!(phone.open(), Opening::NotPaired);
    assert!(!phone.wants_notifications());
    assert!(phone.set_notifications(true).is_err());
    assert!(core.requests().last().unwrap().starts_with("POST /api/unpair "));
}

#[test]
fn signing_out_wipes_the_phone_when_the_core_is_away_or_the_record_is_damaged() {
    let closed = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
    let away = FakeCore { address: closed, seen: Arc::default() }.paired_phone(HOME);
    problem(away.open());
    let done = away.sign_out(Vec::new());
    assert_eq!(done.token, Token::MayStillWork);
    assert!(done.warning().unwrap().contains("annex token revoke"));
    assert_eq!(away.pairing(), Ok(None));

    let vault = MemoryVault::default();
    vault.write("not a record").unwrap();
    let damaged = Phone::new(vault);
    assert!(problem(damaged.open()).contains("cannot be read"));
    assert!(damaged.sign_out(Vec::new()).warning().unwrap().contains("may still be valid"));
    assert_eq!(damaged.pairing(), Ok(None));
}

#[derive(Default)]
struct FaultyVault {
    entry: MemoryVault,
    cannot_read: AtomicBool,
    cannot_write: bool,
}

impl Vault for FaultyVault {
    fn read(&self) -> Result<Option<String>, String> {
        if self.cannot_read.load(SeqCst) { Err("the key store is locked".into()) } else { self.entry.read() }
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        if self.cannot_write { Err("no room".into()) } else { self.entry.write(secret) }
    }

    fn clear(&self) -> Result<(), String> {
        self.cannot_read.store(false, SeqCst);
        self.entry.clear()
    }
}

#[test]
fn an_entry_that_cannot_be_read_never_counts_as_signed_out_at_the_core() {
    for cannot_write in [false, true] {
        let vault = FaultyVault { cannot_read: true.into(), cannot_write, ..Default::default() };
        let phone = Phone::new(vault);
        let first = phone.sign_out(Vec::new());
        assert_eq!(first.token, Token::MayStillWork);
        assert_eq!(phone.sign_out(Vec::new()), first);
        assert_eq!(phone.open(), Opening::TokenMayStillWork);
        assert_eq!(phone.pair(HOME, CODE, true).unwrap_err(), first.warning().unwrap());
        phone.dismiss_warning().unwrap();
        assert_eq!(phone.open(), Opening::NotPaired);
        assert_eq!(phone.sign_out(Vec::new()).warning(), None);
    }
}

#[test]
fn the_warning_about_the_token_outlives_the_app_and_holds_no_secret() {
    let vault = Arc::new(MemoryVault::default());
    vault.write("not a record").unwrap();
    Phone::new(vault.clone()).sign_out(Vec::new());
    assert_eq!(Phone::new(vault.clone()).open(), Opening::TokenMayStillWork);
    assert_eq!(vault.read().unwrap().unwrap(), "the token may still work");
    Phone::new(vault.clone()).dismiss_warning().unwrap();
    assert_eq!(vault.read().unwrap(), None);
}

#[test]
fn the_warning_is_kept_before_the_core_is_asked_and_goes_when_the_token_ends() {
    let core = FakeCore::start(Kind::Core);
    let vault = Arc::new(core.kept_entry(HOME));
    let notes = Arc::new(Mutex::new(Vec::new()));
    let watched = WatchedVault { entry: vault.clone(), notes: notes.clone(), heard: core.seen.clone() };
    let phone = Phone::with_client(watched, CoreClient::that_finds(Always(core.address)));
    assert_eq!(phone.sign_out(Vec::new()).token, Token::Ended);
    assert_eq!(*notes.lock().unwrap(), [0]);
    assert_eq!((phone.open(), vault.read().unwrap()), (Opening::NotPaired, None));
}

#[test]
fn the_warning_is_kept_before_the_web_data_is_wiped_as_the_app_may_be_stopped_there() {
    let core = FakeCore::start(Kind::Core);
    let vault = Arc::new(core.kept_entry(HOME));
    let phone = Phone::with_client(vault.clone(), CoreClient::that_finds(Always(core.address)));
    let mut kept_meanwhile = None;
    phone.sign_out(vec![WipeStep::new("the page's data", || {
        kept_meanwhile = vault.read()?;
        Ok(())
    })]);
    assert_eq!(kept_meanwhile.as_deref(), Some("the token may still work"));
    assert_eq!(vault.read(), Ok(None));
}

struct WatchedVault {
    entry: Arc<MemoryVault>,
    notes: Arc<Mutex<Vec<usize>>>,
    heard: Arc<Mutex<Vec<String>>>,
}

impl Vault for WatchedVault {
    fn read(&self) -> Result<Option<String>, String> {
        self.entry.read()
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        self.notes.lock().unwrap().push(self.heard.lock().unwrap().len());
        self.entry.write(secret)
    }

    fn clear(&self) -> Result<(), String> {
        self.entry.clear()
    }
}

#[test]
fn a_notification_never_says_what_the_task_is() {
    let read = |kind: &str| serde_json::from_str::<Notice>(&format!("\"{kind}\"")).map(Notice::text);
    assert_eq!(read("approval").unwrap(), "Approval requested");
    assert_eq!(read("finished").unwrap(), "Task finished");
    assert_eq!(read("failed").unwrap(), "Task failed");
    assert!(read("rm -rf build").is_err());
}

struct StuckVault(MemoryVault);

impl Vault for StuckVault {
    fn read(&self) -> Result<Option<String>, String> {
        self.0.read()
    }

    fn write(&self, secret: &str) -> Result<(), String> {
        self.0.write(secret)
    }

    fn clear(&self) -> Result<(), String> {
        Err("the key store is locked".into())
    }
}

#[test]
fn every_step_of_the_wipe_runs_whatever_the_others_do() {
    let core = FakeCore::start(Kind::Core);
    let vault = StuckVault(core.kept_entry(HOME));
    let phone = Phone::with_client(vault, CoreClient::that_finds(Always(core.address)));
    let ran = Mutex::new(Vec::new());
    let step = |what: &'static str, result: Result<(), String>| {
        let ran = &ran;
        WipeStep::new(what, move || {
            ran.lock().unwrap().push(what);
            result
        })
    };
    let done = phone.sign_out(vec![step("the cookies", Err("no".into())), step("the cache", Ok(())), step("the notifications", Err("no".into()))]);
    assert_eq!(*ran.lock().unwrap(), ["the cookies", "the cache", "the notifications"]);
    assert_eq!(done.left_behind, ["the address and token of your core", "the cookies", "the notifications"]);
    assert_eq!(done.warning().unwrap(), "This phone could not wipe the address and token of your core, the cookies, the notifications.");
    assert_eq!(done.token, Token::Ended);
}

#[test]
fn the_phone_is_wiped_before_the_core_is_asked() {
    let core = FakeCore::start(Kind::Core);
    let phone = core.paired_phone(HOME);
    let done = phone.sign_out(vec![WipeStep::new("the cookies", || if core.requests().is_empty() && phone.open() == Opening::TokenMayStillWork { Ok(()) } else { Err("too late".into()) })]);
    assert_eq!(done.left_behind, Vec::<&str>::new());
}

#[test]
fn a_page_key_ends_when_the_next_one_is_made() {
    let key = PageKey::default();
    assert!(!key.is("") && key.script_that_gives_it("mark").is_none());
    let next = || {
        key.renew().unwrap();
        key.script_that_gives_it("mark").unwrap().split('"').nth(1).unwrap().to_string()
    };
    let (first, second) = (next(), next());
    assert_eq!((first.len(), second.len()), (64, 64));
    assert!(key.is(&second) && !key.is(&first) && !key.is(""));
}

#[test]
fn only_the_top_page_waits_for_a_key() {
    let script = script_that_waits_for_a_key("mark");
    assert!(script.starts_with("if (window.top === window) {") && script.contains("\"mark\"") && script.ends_with("\n}"));
}
