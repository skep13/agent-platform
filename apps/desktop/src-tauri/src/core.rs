//! The core this app starts when none is running: find the bundled one, give it a default config
//! on first launch, start it, wait until it listens, and stop it again when the app quits.

use hmac::{Hmac, KeyInit, Mac};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::Url;

/// How long a fresh core may take to start listening.
const START_TIMEOUT: Duration = Duration::from_secs(45);
/// How long a core gets to shut down cleanly before it is killed.
const STOP_TIMEOUT: Duration = Duration::from_secs(8);

/// Connects to the server at `base`, trying every address its name has.
fn dial(base: &Url) -> Option<TcpStream> {
    let host = base.host_str()?.trim_start_matches('[').trim_end_matches(']').to_string();
    let port = base.port_or_known_default()?;
    if base.scheme() != "http" {
        return None; // https cores are someone else's; the app only probes plain local ones.
    }
    let stream = (host.as_str(), port).to_socket_addrs().ok()?.find_map(|addr| TcpStream::connect_timeout(&addr, Duration::from_millis(800)).ok())?;
    stream.set_write_timeout(Some(Duration::from_secs(3))).ok()?;
    Some(stream)
}

fn send_get(stream: &mut TcpStream, base: &Url, path: &str) -> Option<()> {
    let host_header = base.host_str()?;
    let port = base.port_or_known_default()?;
    let request = format!("GET {path} HTTP/1.1\r\nHost: {host_header}:{port}\r\nConnection: close\r\n\r\n");
    stream.write_all(request.as_bytes()).ok()
}

/// How long all of an answer may take, however slowly it comes in.
const ANSWER_TIMEOUT: Duration = Duration::from_secs(3);

/// The status code a GET of `path` on `base` answers with, or None if nothing answers.
pub fn http_status(base: &Url, path: &str) -> Option<u16> {
    let mut stream = dial(base)?;
    send_get(&mut stream, base, path)?;
    let head = read_answer(&mut stream, 64, Instant::now() + ANSWER_TIMEOUT);
    parse_status(&String::from_utf8_lossy(&head))
}

/// What comes in until the other side closes, `limit` bytes are there or `deadline` passes.
fn read_answer(stream: &mut TcpStream, limit: usize, deadline: Instant) -> Vec<u8> {
    let mut answer = Vec::new();
    let mut part = [0u8; 1024];
    while answer.len() < limit {
        let left = deadline.saturating_duration_since(Instant::now());
        if left.is_zero() || stream.set_read_timeout(Some(left)).is_err() {
            break;
        }
        match stream.read(&mut part[..(limit - answer.len()).min(1024)]) {
            Ok(n) if n > 0 => answer.extend_from_slice(&part[..n]),
            _ => break,
        }
    }
    answer
}

fn parse_status(head: &str) -> Option<u16> {
    let mut parts = head.split_whitespace();
    if !parts.next()?.starts_with("HTTP/") {
        return None;
    }
    parts.next()?.parse().ok()
}

/// A core is there if /api/info answers, with its details (200, sign-in off) or asking for a
/// token (401). Anything else on that port is not a core.
pub fn core_answers(base: &Url) -> bool {
    matches!(http_status(base, "/api/info"), Some(200) | Some(401))
}

/// What is at an address on this machine.
#[derive(Debug, PartialEq)]
pub enum Found {
    Core,
    /// Something holds the port but does not answer as a core, so a core can't be started there.
    Other,
    Nothing,
}

pub fn look_at(base: &Url) -> Found {
    if core_answers(base) {
        return Found::Core;
    }
    if dial(base).is_some() { Found::Other } else { Found::Nothing }
}

/// `localhost` as the numeric address something listens on (127.0.0.1 if nothing does), so the
/// page is opened on the same listener that was checked.
pub fn numeric_loopback(base: &Url) -> Url {
    if base.host_str() != Some("localhost") {
        return base.clone();
    }
    let at = |ip: &str| {
        let mut url = base.clone();
        let _ = url.set_host(Some(ip));
        url
    };
    let (v4, v6) = (at("127.0.0.1"), at("[::1]"));
    if dial(&v4).is_none() && dial(&v6).is_some() { v6 } else { v4 }
}

/// The first of `tokens` that the core at `base` proves to know. Any program can answer on the
/// port while no core runs, so a token is only handed over after this. Neither side sends the
/// token, and the address and port this app connected to are part of what is sealed, so a program
/// there cannot pass the question on to the core (see `prove` in packages/core/src/auth.ts).
pub fn known_token(base: &Url, tokens: Vec<String>) -> Option<String> {
    let deadline = Instant::now() + ANSWER_TIMEOUT;
    tokens.into_iter().take_while(|_| Instant::now() < deadline).find(|token| proves(base, token, deadline).unwrap_or(false))
}

fn proves(base: &Url, token: &str, deadline: Instant) -> Option<bool> {
    let mut stream = dial(base)?;
    let peer = stream.peer_addr().ok()?;
    let (address, port) = (peer.ip().to_string(), peer.port());
    let mut nonce = [0u8; 32];
    getrandom::fill(&mut nonce).ok()?;
    let nonce = hex(&nonce);
    send_get(&mut stream, base, &format!("/api/core-proof?nonce={nonce}&claim={}", seal(token, "claim", &nonce, &address, port)))?;
    let answer = read_answer(&mut stream, 4096, deadline);
    Some(String::from_utf8_lossy(&answer).contains(&seal(token, "core", &nonce, &address, port)))
}

fn seal(token: &str, label: &str, nonce: &str, address: &str, port: u16) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(&Sha256::digest(token.as_bytes())).expect("HMAC takes a key of any length");
    mac.update(format!("{label}\n{nonce}\n{address}\n{port}").as_bytes());
    hex(&mac.finalize().into_bytes())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The bundled pieces: the Node.js runtime and the core's entry file.
pub struct Bundle {
    pub node: PathBuf,
    pub main: PathBuf,
}

/// Finds the bundled core. ANNEX_NODE and ANNEX_CORE_DIR (a folder laid out like the repository,
/// such as the repository itself) override it, for development builds that carry no core.
pub fn find_bundle(exe_dir: Option<&Path>, resource_dir: Option<&Path>) -> Option<Bundle> {
    let env_path = |k: &str| std::env::var(k).ok().filter(|s| !s.trim().is_empty()).map(PathBuf::from);
    let main = env_path("ANNEX_CORE_DIR")
        .or_else(|| resource_dir.map(|r| r.join("core")))
        .map(|dir| dir.join("packages").join("core").join("dist").join("main.js"))
        .filter(|p| p.is_file())?;
    let node_name = if cfg!(windows) { "node.exe" } else { "node" };
    let node = env_path("ANNEX_NODE").or_else(|| exe_dir.map(|d| d.join(node_name)).filter(|p| p.is_file()))?;
    Some(Bundle { node, main })
}

/// The user's home folder.
pub fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")).map(PathBuf::from).filter(|p| p.is_absolute())
}

/// The config written on first launch: the core on this machine only, sign-in by token, a local
/// Ollama as the first model server (picked up whenever it runs), and a plain folder for chats.
pub fn default_config(port: u16, workspace: &Path) -> String {
    // JSON strings are valid YAML, so the path needs no escaping rules of its own.
    let workspace = serde_json::to_string(&workspace.to_string_lossy()).unwrap_or_else(|_| "\"\"".into());
    format!(
        "# Written by the desktop app on first launch. Edit freely; see config.example.yaml in the\n\
         # repository for every setting. The app only writes this file when it is missing.\n\
         \n\
         brand:\n  name: Oriel\n\
         \n\
         server:\n  host: 127.0.0.1\n  port: {port}\n  auth: token\n\
         \n\
         dataDir: ./data\n\
         \n\
         tasks:\n  # The folder chats and jobs work in. Point it at a git repository for coding jobs.\n  workspace: {workspace}\n\
         \n\
         providers:\n  - id: local\n    baseUrl: http://127.0.0.1:11434/v1   # Ollama; add your own model servers or keys here\n    data: local-only\n"
    )
}

/// The config the core will use: AGENT_PLATFORM_CONFIG if set, else ~/.annex/config.yaml, which
/// is written (with the folder for chats) when it is missing. Returns its path and whether it is new.
pub fn ensure_config(home: &Path, port: u16) -> std::io::Result<(PathBuf, bool)> {
    if let Some(given) = std::env::var_os("AGENT_PLATFORM_CONFIG").map(PathBuf::from).filter(|p| !p.as_os_str().is_empty()) {
        return Ok((given, false));
    }
    let path = home.join(".annex").join("config.yaml");
    if path.exists() {
        return Ok((path, false));
    }
    let workspace = home.join("annex-files");
    let fresh = fs::read_dir(&workspace).map(|mut d| d.next().is_none()).unwrap_or(true);
    fs::create_dir_all(&workspace)?;
    // Chats work in a git working copy of the workspace, so a new, empty folder becomes a
    // repository with one empty commit. A folder that already holds files is left as it is.
    if fresh {
        make_repository(&workspace);
    }
    fs::create_dir_all(path.parent().unwrap())?;
    write_private(&path, &default_config(port, &workspace))?;
    Ok((path, true))
}

/// How to give the core another port. The app's address and the core's own setting have to agree,
/// or the app looks in one place while the core listens in another.
pub fn port_advice(home: &Path) -> String {
    let address = home.join(".annex").join("server-url");
    let config = std::env::var_os("AGENT_PLATFORM_CONFIG").map(PathBuf::from).filter(|p| !p.as_os_str().is_empty()).unwrap_or_else(|| home.join(".annex").join("config.yaml"));
    let step = format!("put the new address, such as http://127.0.0.1:4401, in {}", address.display());
    if config.exists() { format!("{step}, and the same port under server in {}", config.display()) } else { step }
}

/// The last thing the core wrote to its log, to show why it stopped.
pub fn last_line(log: &Path) -> Option<String> {
    let text = String::from_utf8_lossy(&fs::read(log).ok()?).into_owned();
    text.lines().rev().map(str::trim).find(|l| !l.is_empty()).map(|l| l.chars().take(300).collect())
}

/// Whether git can run here without setting anything off. On a Mac without the command line
/// tools, /usr/bin/git only opens Apple's installer, so that case counts as no git.
pub fn git_available() -> bool {
    #[cfg(target_os = "macos")]
    if !Command::new("xcode-select").arg("-p").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success()) {
        return false;
    }
    Command::new("git").arg("--version").stdout(Stdio::null()).stderr(Stdio::null()).status().is_ok_and(|s| s.success())
}

/// `git init` and one empty commit, made as the core makes its own commits. Without git the
/// folder stays plain and chats say how to fix it.
fn make_repository(folder: &Path) -> bool {
    if !git_available() {
        return false;
    }
    let git = |args: &[&str]| {
        Command::new("git")
            .args(["-c", "user.name=Annex", "-c", "user.email=annex@localhost", "-c", "init.defaultBranch=main", "-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(folder)
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .is_ok_and(|s| s.success())
    };
    git(&["init", "-q"]) && git(&["commit", "-q", "--allow-empty", "-m", "Start"])
}

/// Options that make a new file readable by its owner only.
fn private_file() -> fs::OpenOptions {
    #[allow(unused_mut)]
    let mut options = fs::OpenOptions::new();
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options
}

/// The same for a file that was there before, such as the log of an older app.
fn keep_private(file: &fs::File) {
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = file.set_permissions(fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    let _ = file;
}

fn write_private(path: &Path, text: &str) -> std::io::Result<()> {
    private_file().write(true).create_new(true).open(path)?.write_all(text.as_bytes())
}

/// What the core says on its output that the app needs.
#[derive(Debug, PartialEq)]
pub enum CoreLine {
    Ready(Url),
    OwnerToken(PathBuf),
}

pub fn read_core_line(line: &str) -> Option<CoreLine> {
    if let Some(rest) = line.strip_prefix("annex-ready ") {
        return Url::parse(rest.trim()).ok().map(CoreLine::Ready);
    }
    let rest = line.strip_prefix("auth: token (owner token in ")?;
    let path = rest.trim_end().strip_suffix(')')?;
    Some(CoreLine::OwnerToken(PathBuf::from(path)))
}

/// A core this app started. Dropping it does not stop it; call `stop`.
pub struct LocalCore {
    child: Child,
    pub url: Url,
    pub token_file: Option<PathBuf>,
}

#[derive(Debug)]
pub enum StartError {
    Spawn(std::io::Error),
    Exited(Option<i32>),
    Timeout,
}

impl LocalCore {
    /// Starts the bundled core on `config` and waits until it listens. Its output goes to `log`.
    pub fn start(bundle: &Bundle, config: &Path, home: &Path, log: PathBuf) -> Result<LocalCore, StartError> {
        if let Some(dir) = log.parent() {
            let _ = fs::create_dir_all(dir);
        }
        let file = private_file().create(true).append(true).open(&log).map_err(StartError::Spawn)?;
        keep_private(&file);
        let err_file = file.try_clone().map_err(StartError::Spawn)?;
        let mut child = Command::new(&bundle.node)
            .arg(&bundle.main)
            .current_dir(home.join(".annex"))
            .env("AGENT_PLATFORM_CONFIG", config)
            .env("ANNEX_EXIT_WITH_PARENT", "1")
            .env("NO_COLOR", "1")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::from(err_file))
            .spawn()
            .map_err(StartError::Spawn)?;
        let stdout = child.stdout.take().expect("piped stdout");
        let (tx, rx) = mpsc::channel();
        // Keeps draining the core's output into the log for as long as it runs.
        thread::spawn(move || {
            let mut file = file;
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let _ = writeln!(file, "{line}");
                if let Some(found) = read_core_line(&line) {
                    let _ = tx.send(found);
                }
            }
        });
        let deadline = Instant::now() + START_TIMEOUT;
        let mut token_file = None;
        loop {
            match rx.recv_timeout(Duration::from_millis(200)) {
                Ok(CoreLine::OwnerToken(p)) => token_file = Some(p),
                Ok(CoreLine::Ready(url)) => return Ok(LocalCore { child, url, token_file }),
                Err(_) => {}
            }
            if let Ok(Some(status)) = child.try_wait() {
                return Err(StartError::Exited(status.code()));
            }
            if Instant::now() > deadline {
                let _ = child.kill();
                let _ = child.wait();
                return Err(StartError::Timeout);
            }
        }
    }

    pub fn token(&self) -> Option<String> {
        let path = self.token_file.as_ref()?;
        fs::read_to_string(path).ok().map(|s| s.trim().to_string()).filter(|s| !s.is_empty())
    }

    pub fn running(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(None))
    }

    /// Closes the core's stdin, which makes it shut down cleanly; kills it if it takes too long.
    pub fn stop(mut self) {
        drop(self.child.stdin.take());
        let deadline = Instant::now() + STOP_TIMEOUT;
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(100));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("oriel-desktop-test-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn reads_the_status_line() {
        assert_eq!(parse_status("HTTP/1.1 401 Unauthorized\r\n"), Some(401));
        assert_eq!(parse_status("HTTP/1.0 200 OK"), Some(200));
        assert_eq!(parse_status("SSH-2.0-OpenSSH"), None);
        assert_eq!(parse_status(""), None);
    }

    #[test]
    fn a_core_answers_on_api_info_and_other_servers_do_not() {
        for (reply, expected) in [("HTTP/1.1 401 Unauthorized\r\n\r\n", true), ("HTTP/1.1 404 Not Found\r\n\r\n", false)] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let port = listener.local_addr().unwrap().port();
            let handle = thread::spawn(move || {
                let (mut s, _) = listener.accept().unwrap();
                let mut got = Vec::new();
                let mut buf = [0u8; 512];
                while !String::from_utf8_lossy(&got).contains("\r\n\r\n") {
                    let n = s.read(&mut buf).unwrap();
                    assert!(n > 0);
                    got.extend_from_slice(&buf[..n]);
                }
                assert!(String::from_utf8_lossy(&got).starts_with("GET /api/info HTTP/1.1\r\n"));
                s.write_all(reply.as_bytes()).unwrap();
            });
            assert_eq!(core_answers(&Url::parse(&format!("http://127.0.0.1:{port}")).unwrap()), expected);
            handle.join().unwrap();
        }
    }

    #[test]
    fn nothing_listening_means_no_core() {
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        assert!(!core_answers(&Url::parse(&format!("http://127.0.0.1:{port}")).unwrap()));
    }

    #[test]
    fn localhost_finds_a_core_that_only_listens_on_127_0_0_1() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut s = stream.unwrap();
                let _ = s.read(&mut [0u8; 512]);
                let _ = s.write_all(b"HTTP/1.1 401 Unauthorized\r\n\r\n");
            }
        });
        assert!(core_answers(&Url::parse(&format!("http://localhost:{port}")).unwrap()));
    }

    #[test]
    fn picks_out_the_lines_it_needs() {
        assert_eq!(read_core_line("annex-ready http://127.0.0.1:4472"), Some(CoreLine::Ready(Url::parse("http://127.0.0.1:4472").unwrap())));
        assert_eq!(read_core_line("auth: token (owner token in /h/.annex/data/owner-token)"), Some(CoreLine::OwnerToken("/h/.annex/data/owner-token".into())));
        assert_eq!(read_core_line("Oriel core on http://127.0.0.1:4400"), None);
        assert_eq!(read_core_line("auth: off, loopback only"), None);
    }

    #[test]
    fn the_default_config_is_local_with_sign_in() {
        let text = default_config(4472, Path::new("/Users/someone/annex-files"));
        assert!(text.contains("  host: 127.0.0.1\n  port: 4472\n  auth: token\n"));
        assert!(text.contains("  workspace: \"/Users/someone/annex-files\"\n"));
        assert!(text.contains("brand:\n  name: Oriel\n"));
        assert!(text.contains("dataDir: ./data\n"));
    }

    #[test]
    fn writes_the_config_once_and_never_over_an_existing_one() {
        if std::env::var_os("AGENT_PLATFORM_CONFIG").is_some() {
            return;
        }
        let home = scratch("config");
        let (path, written) = ensure_config(&home, 4472).unwrap();
        assert!(written);
        assert_eq!(path, home.join(".annex/config.yaml"));
        assert!(home.join("annex-files").is_dir());
        assert_eq!(home.join("annex-files/.git").is_dir(), git_available());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o777, 0o600);
        }
        fs::write(&path, "server:\n  port: 5000\n").unwrap();
        let (again, written) = ensure_config(&home, 4472).unwrap();
        assert!(!written);
        assert_eq!(fs::read_to_string(again).unwrap(), "server:\n  port: 5000\n");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn the_advice_names_both_places_a_port_is_set() {
        if std::env::var_os("AGENT_PLATFORM_CONFIG").is_some() {
            return;
        }
        let home = scratch("advice");
        assert!(!port_advice(&home).contains("config.yaml"));
        ensure_config(&home, 4400).unwrap();
        let advice = port_advice(&home);
        assert!(advice.contains(&home.join(".annex").join("server-url").display().to_string()), "{advice}");
        assert!(advice.contains(&home.join(".annex").join("config.yaml").display().to_string()), "{advice}");
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn the_last_line_of_the_log_says_why() {
        let dir = scratch("why");
        let log = dir.join("core.log");
        assert_eq!(last_line(&log), None);
        fs::write(&log, "config: x\ndata error: Another core is using /d.\n\n").unwrap();
        assert_eq!(last_line(&log).as_deref(), Some("data error: Another core is using /d."));
        let _ = fs::remove_dir_all(dir);
    }

    #[test]
    fn a_folder_with_files_is_not_made_a_repository() {
        if std::env::var_os("AGENT_PLATFORM_CONFIG").is_some() {
            return;
        }
        let home = scratch("files");
        fs::create_dir_all(home.join("annex-files")).unwrap();
        fs::write(home.join("annex-files/notes.txt"), "mine").unwrap();
        ensure_config(&home, 4472).unwrap();
        assert!(!home.join("annex-files/.git").exists());
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn a_port_held_by_something_else_is_not_free() {
        let quiet = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://127.0.0.1:{}", quiet.local_addr().unwrap().port())).unwrap();
        assert_eq!(look_at(&url), Found::Other);
        drop(quiet);
        assert_eq!(look_at(&url), Found::Nothing);
    }

    #[test]
    fn localhost_becomes_the_address_that_answers() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert_eq!(numeric_loopback(&Url::parse(&format!("http://localhost:{port}")).unwrap()).as_str(), format!("http://127.0.0.1:{port}/"));
        let named = Url::parse("http://192.168.3.7:4400/").unwrap();
        assert_eq!(numeric_loopback(&named), named);
    }

    /// Answers one request per connection as a core that knows `token` would when it is reached at
    /// `address` (on another port, if `other_port`), as behind a relay, or, with no token, by
    /// sending back whatever it was asked.
    fn answer_proofs(token: Option<&'static str>, address: &'static str, other_port: bool) -> Url {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut s = stream.unwrap();
                let mut buf = [0u8; 1024];
                let n = s.read(&mut buf).unwrap();
                let asked = String::from_utf8_lossy(&buf[..n]).to_string();
                let part = |name: &str| asked.split(name).nth(1).map(|v| v[..64].to_string()).unwrap();
                let (nonce, claim) = (part("nonce="), part("claim="));
                let sealed_port = if other_port { port ^ 1 } else { port };
                let body = match token {
                    Some(t) if seal(t, "claim", &nonce, address, sealed_port) == claim => seal(t, "core", &nonce, address, sealed_port),
                    Some(_) => "not found".into(),
                    None => asked,
                };
                let _ = s.write_all(format!("HTTP/1.1 200 OK\r\n\r\n{{\"proof\":\"{body}\"}}").as_bytes());
            }
        });
        Url::parse(&format!("http://127.0.0.1:{port}")).unwrap()
    }

    #[test]
    fn a_token_goes_only_to_a_core_that_proves_it_knows_it() {
        let tokens = || vec!["old".to_string(), "right".to_string()];
        assert_eq!(known_token(&answer_proofs(Some("right"), "127.0.0.1", false), tokens()), Some("right".into()));
        assert_eq!(known_token(&answer_proofs(Some("another"), "127.0.0.1", false), tokens()), None);
        assert_eq!(known_token(&answer_proofs(Some("right"), "127.0.0.1", true), tokens()), None);
        assert_eq!(known_token(&answer_proofs(Some("right"), "::1", false), tokens()), None);
        assert_eq!(known_token(&answer_proofs(None, "127.0.0.1", false), tokens()), None);
    }

    #[test]
    fn an_answer_that_trickles_in_does_not_hold_the_search() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://127.0.0.1:{}", listener.local_addr().unwrap().port())).unwrap();
        thread::spawn(move || {
            for stream in listener.incoming() {
                let mut s = stream.unwrap();
                thread::spawn(move || {
                    let _ = s.read(&mut [0u8; 1024]);
                    for _ in 0..40 {
                        if s.write_all(b"x").is_err() {
                            return;
                        }
                        thread::sleep(Duration::from_millis(500));
                    }
                });
            }
        });
        let before = Instant::now();
        assert_eq!(known_token(&url, vec!["one".into(), "two".into(), "three".into()]), None);
        assert_eq!(look_at(&url), Found::Other);
        assert!(before.elapsed() < ANSWER_TIMEOUT * 2 + Duration::from_secs(2), "{:?}", before.elapsed());
    }

    #[test]
    fn seals_as_the_core_does() {
        assert_eq!(seal("token", "core", &"0".repeat(64), "127.0.0.1", 4400), "0918a5608ed2074683b13d05c6abea46b07db149a3546c1c04a14a455900e85b");
    }

    #[cfg(unix)]
    #[test]
    fn the_first_commit_is_made_even_when_the_user_signs_commits() {
        if !git_available() {
            return;
        }
        let dir = scratch("signing");
        let settings = dir.join("gitconfig");
        fs::write(&settings, "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = false\n").unwrap();
        std::env::set_var("GIT_CONFIG_GLOBAL", &settings);
        let folder = dir.join("files");
        fs::create_dir_all(&folder).unwrap();
        assert!(make_repository(&folder));
        std::env::remove_var("GIT_CONFIG_GLOBAL");
        let _ = fs::remove_dir_all(dir);
    }

    #[cfg(unix)]
    #[test]
    fn a_started_core_logs_privately_and_stops_when_its_stdin_closes() {
        use std::os::unix::fs::PermissionsExt;
        let home = scratch("start");
        fs::create_dir_all(home.join(".annex")).unwrap();
        let main = home.join("core.sh");
        fs::write(&main, "echo 'auth: token (owner token in /h/owner-token)'\necho 'annex-ready http://127.0.0.1:4472'\ncat > /dev/null\necho stopped\n").unwrap();
        let log = home.join(".annex/logs/desktop-core.log");
        fs::create_dir_all(log.parent().unwrap()).unwrap();
        fs::write(&log, "from an older app\n").unwrap();
        fs::set_permissions(&log, fs::Permissions::from_mode(0o644)).unwrap();
        let mut core = LocalCore::start(&Bundle { node: "/bin/sh".into(), main }, &home.join("config.yaml"), &home, log.clone()).unwrap();
        assert_eq!(core.token_file, Some("/h/owner-token".into()));
        assert!(core.running());
        assert_eq!(fs::metadata(&log).unwrap().permissions().mode() & 0o777, 0o600);
        let before = Instant::now();
        core.stop();
        assert!(before.elapsed() < STOP_TIMEOUT);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn no_bundle_without_both_pieces() {
        if std::env::var_os("ANNEX_CORE_DIR").is_some() || std::env::var_os("ANNEX_NODE").is_some() {
            return;
        }
        let dir = scratch("bundle");
        assert!(find_bundle(Some(&dir), Some(&dir)).is_none());
        let main = dir.join("core/packages/core/dist/main.js");
        fs::create_dir_all(main.parent().unwrap()).unwrap();
        fs::write(&main, "").unwrap();
        assert!(find_bundle(Some(&dir), Some(&dir)).is_none());
        fs::write(dir.join(if cfg!(windows) { "node.exe" } else { "node" }), "").unwrap();
        let found = find_bundle(Some(&dir), Some(&dir)).unwrap();
        assert_eq!(found.main, main);
        let _ = fs::remove_dir_all(dir);
    }
}
