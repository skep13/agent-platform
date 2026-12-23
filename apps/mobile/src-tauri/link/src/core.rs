use crate::address::CoreAddress;
use hmac::{Hmac, KeyInit, Mac};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{net::IpAddr, sync::Arc, time::Duration};
use ureq::{
    config::Config,
    http::{Request, StatusCode},
    tls::TlsConfig,
    Agent,
};

const ANSWER_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_ANSWER_BYTES: u64 = 256 * 1024;
const TOKEN_LENGTH: usize = 43;

const NO_ANSWER: &str = "The core did not answer. Check that it is running and that this phone can reach it.";
const NOT_A_CORE: &str = "Something answered at this address, but not as a core.";

pub struct CoreClient(Agent);

#[derive(Debug, PartialEq, Deserialize)]
pub struct NewToken {
    pub name: String,
    pub token: String,
}

#[derive(Debug, PartialEq)]
pub enum Standing {
    Known,
    Refused,
    Unproven,
    Unreachable(String),
}

struct Answer {
    status: StatusCode,
    body: Value,
}

#[allow(deprecated)]
fn settings() -> Config {
    let tls = TlsConfig::builder().unversioned_rustls_crypto_provider(Arc::new(rustls::crypto::ring::default_provider())).build();
    Agent::config_builder()
        .tls_config(tls)
        .timeout_global(Some(ANSWER_TIMEOUT))
        .max_redirects(0)
        .max_redirects_will_error(false)
        .http_status_as_error(false)
        .proxy(None)
        .user_agent("phone-app")
        .build()
}

impl Default for CoreClient {
    fn default() -> Self {
        CoreClient(settings().into())
    }
}

impl CoreClient {
    #[cfg(test)]
    pub fn that_finds(resolver: impl ureq::unversioned::resolver::Resolver) -> Self {
        CoreClient(Agent::with_parts(settings(), ureq::unversioned::transport::DefaultConnector::default(), resolver))
    }

    pub fn pair(&self, address: &CoreAddress, code: &str) -> Result<NewToken, String> {
        let answer = self.send("POST", &address.at("/api/pair"), None, Some(json!({ "code": code })))?;
        if answer.status != StatusCode::CREATED {
            return Err(answer.body["error"].as_str().unwrap_or(NOT_A_CORE).to_string());
        }
        let made: NewToken = serde_json::from_value(answer.body).map_err(|_| NOT_A_CORE.to_string())?;
        if is_token(&made.token) { Ok(made) } else { Err(NOT_A_CORE.into()) }
    }

    pub fn standing(&self, address: &CoreAddress, token: &str) -> Standing {
        if !address.is_encrypted() {
            match self.proves(address, token) {
                Ok(true) => {}
                Ok(false) => return Standing::Unproven,
                Err(why) => return Standing::Unreachable(why),
            }
        }
        match self.send("GET", &address.at("/api/info"), Some(token), None) {
            Ok(answer) if answer.status == StatusCode::OK && answer.body["auth"] == "token" => Standing::Known,
            Ok(answer) if answer.status == StatusCode::UNAUTHORIZED => Standing::Refused,
            Ok(answer) => Standing::Unreachable(answer.body["error"].as_str().unwrap_or(NOT_A_CORE).to_string()),
            Err(why) => Standing::Unreachable(why),
        }
    }

    pub fn unpair(&self, address: &CoreAddress, token: &str) -> bool {
        if !address.is_encrypted() && !self.proves(address, token).unwrap_or(false) {
            return false;
        }
        let ended = |answer: Answer| matches!(answer.status, StatusCode::OK | StatusCode::UNAUTHORIZED);
        self.send("POST", &address.at("/api/unpair"), Some(token), Some(json!({}))).is_ok_and(ended)
    }

    fn proves(&self, address: &CoreAddress, token: &str) -> Result<bool, String> {
        let url = address.url();
        let ip = url.host_str().and_then(|host| host.trim_matches(['[', ']']).parse::<IpAddr>().ok()).ok_or(NO_ANSWER)?;
        let port = url.port_or_known_default().ok_or(NO_ANSWER)?;
        let mut nonce = [0u8; 32];
        getrandom::fill(&mut nonce).map_err(|_| "This phone could not make a random number.".to_string())?;
        let nonce = hex(&nonce);
        let claim = seal(token, "claim", &nonce, ip, port);
        let answer = self.send("GET", &address.at(&format!("/api/core-proof?nonce={nonce}&claim={claim}")), None, None)?;
        Ok(answer.status == StatusCode::OK && answer.body["proof"] == seal(token, "core", &nonce, ip, port))
    }

    fn send(&self, method: &str, url: &str, token: Option<&str>, body: Option<Value>) -> Result<Answer, String> {
        let mut request = Request::builder().method(method).uri(url).header("accept", "application/json");
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        let sent = match body {
            Some(body) => request.header("content-type", "application/json").body(body.to_string()).map(|request| self.0.run(request)),
            None => request.body(()).map(|request| self.0.run(request)),
        };
        let mut response = sent.map_err(|_| NO_ANSWER.to_string())?.map_err(why_not)?;
        let text = response.body_mut().with_config().limit(MAX_ANSWER_BYTES).read_to_string().map_err(why_not)?;
        Ok(Answer { status: response.status(), body: serde_json::from_str(&text).unwrap_or(Value::Null) })
    }
}

fn why_not(error: ureq::Error) -> String {
    match error {
        ureq::Error::Rustls(_) => "The core's certificate could not be checked, so nothing was sent.".into(),
        ureq::Error::Io(error) if error.get_ref().is_some_and(|inner| inner.is::<rustls::Error>()) => "The core's certificate could not be checked, so nothing was sent.".into(),
        ureq::Error::BodyExceedsLimit(_) => NOT_A_CORE.into(),
        _ => NO_ANSWER.into(),
    }
}

fn is_token(text: &str) -> bool {
    text.len() >= TOKEN_LENGTH && text.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_')
}

fn seal(token: &str, label: &str, nonce: &str, address: IpAddr, port: u16) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(&Sha256::digest(token.as_bytes())).expect("HMAC takes a key of any length");
    mac.update(format!("{label}\n{nonce}\n{address}\n{port}").as_bytes());
    hex(&mac.finalize().into_bytes())
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
