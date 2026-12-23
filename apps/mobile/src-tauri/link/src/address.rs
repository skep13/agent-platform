use std::net::Ipv4Addr;
use url::{Host, Url};

const PAIRING_SCHEME: &str = "annex";
const PAIRING_HOST: &str = "pair";
const SHARE_PATH: &str = "/api/shared/";
const SHARE_TOKEN_LENGTH: usize = 43;
const PHONE_PAGE: &str = "/";

const NOT_AN_ADDRESS: &str = "That is not an address. It looks like https://annex.example.com.";
const ORIGIN_ONLY: &str = "Give the address of the core only, such as https://annex.example.com, with nothing after it.";
const HTTPS_NEEDED: &str = "This address needs https. Plain http works only for a private address in numbers, such as http://192.168.1.20:4400.";
const THIS_PHONE: &str = "That address means this phone itself, not your computer.";
const NOT_A_PAIRING_CODE: &str = "That is not a code from your core. Make one with annex phone, or in the app under Phone app.";
const NOT_A_SHARE_LINK: &str = "That is not a share link. It looks like https://annex.example.com/api/shared/ and 43 letters and digits.";

#[derive(Debug, Clone, PartialEq)]
pub struct CoreAddress(Url);

impl CoreAddress {
    pub fn read(typed: &str) -> Result<CoreAddress, String> {
        let typed = typed.trim();
        let url = Url::parse(&with_scheme(typed)).map_err(|_| NOT_AN_ADDRESS.to_string())?;
        if !matches!(url.scheme(), "https" | "http") || url.host().is_none() {
            return Err(NOT_AN_ADDRESS.into());
        }
        if has_more_than_origin(&url) {
            return Err(ORIGIN_ONLY.into());
        }
        if is_this_device(&url) {
            return Err(THIS_PHONE.into());
        }
        if url.scheme() == "http" && !is_home(&url) {
            return Err(HTTPS_NEEDED.into());
        }
        Ok(CoreAddress(url))
    }

    pub fn is_encrypted(&self) -> bool {
        self.0.scheme() == "https"
    }

    pub fn url(&self) -> &Url {
        &self.0
    }

    pub fn origin(&self) -> String {
        self.0.origin().ascii_serialization()
    }

    pub fn at(&self, path: &str) -> String {
        format!("{}{path}", self.origin())
    }

    pub fn sign_in_page(&self, token: &str) -> Url {
        let mut url = self.0.clone();
        url.set_fragment(Some(&format!("login={token}&view=phone")));
        url
    }

    pub fn is_origin_of(&self, url: &Url) -> bool {
        self.0.origin() == url.origin()
    }

    pub fn is_phone_page(&self, url: &Url) -> bool {
        self.is_origin_of(url) && url.path() == PHONE_PAGE
    }

    pub fn access_pattern(&self) -> String {
        let host = self.0.host_str().unwrap_or_default().replace(':', "\\:");
        let port = self.0.port().map(|port| format!(":{port}")).unwrap_or_default();
        format!("{}://{host}{port}/", self.0.scheme())
    }
}

fn with_scheme(typed: &str) -> String {
    if typed.contains("://") {
        return typed.to_string();
    }
    let plain = format!("http://{typed}");
    let is_home_address = Url::parse(&plain).is_ok_and(|url| is_home(&url));
    if is_home_address { plain } else { format!("https://{typed}") }
}

fn has_more_than_origin(url: &Url) -> bool {
    url.path() != "/" || url.query().is_some() || url.fragment().is_some() || !url.username().is_empty() || url.password().is_some()
}

fn is_this_device(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(Host::Ipv6(ip)) => ip.is_loopback() || ip.is_unspecified(),
        Some(Host::Domain(name)) => {
            let name = name.trim_end_matches('.');
            name == "localhost" || name.ends_with(".localhost")
        }
        None => true,
    }
}

fn is_shared_carrier_range(ip: Ipv4Addr) -> bool {
    let [first, second, ..] = ip.octets();
    first == 100 && (64..=127).contains(&second)
}

fn is_home(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_private() || is_shared_carrier_range(ip),
        Some(Host::Ipv6(ip)) => ip.is_unique_local(),
        _ => false,
    }
}

#[derive(Debug, PartialEq)]
pub struct Invitation {
    pub address: CoreAddress,
    pub code: String,
}

impl Invitation {
    pub fn read(scanned: &str) -> Result<Invitation, String> {
        let url = Url::parse(scanned.trim()).map_err(|_| NOT_A_PAIRING_CODE.to_string())?;
        if url.scheme() != PAIRING_SCHEME || url.host_str() != Some(PAIRING_HOST) {
            return Err(NOT_A_PAIRING_CODE.into());
        }
        let value_of = |wanted: &str| url.query_pairs().find(|(key, _)| key == wanted).map(|(_, value)| value.into_owned());
        let (Some(address), Some(code)) = (value_of("address"), value_of("code")) else {
            return Err(NOT_A_PAIRING_CODE.into());
        };
        Ok(Invitation { address: CoreAddress::read(&address)?, code })
    }
}

pub fn read_share_link(typed: &str) -> Result<Url, String> {
    let refused = || NOT_A_SHARE_LINK.to_string();
    let url = Url::parse(typed.trim()).map_err(|_| refused())?;
    let token = url.path().strip_prefix(SHARE_PATH).ok_or_else(refused)?;
    let is_token = token.len() == SHARE_TOKEN_LENGTH && token.bytes().all(|byte| byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_');
    if !is_token || url.query().is_some() || url.fragment().is_some() {
        return Err(refused());
    }
    let mut origin = url.clone();
    origin.set_path("");
    CoreAddress::read(origin.as_str())?;
    Ok(url)
}

#[derive(Debug, PartialEq)]
pub enum Travel {
    Inside,
    Browser,
    Nowhere,
}

pub fn is_own_page(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => url.host_str() == Some("tauri.localhost") && url.port().is_none(),
        _ => false,
    }
}

pub fn travel(url: &Url, core: Option<&CoreAddress>) -> Travel {
    if is_own_page(url) || core.is_some_and(|core| core.is_origin_of(url)) || matches!(url.as_str(), "about:blank" | "about:srcdoc") {
        return Travel::Inside;
    }
    if url.scheme() == "https" && url.username().is_empty() && url.password().is_none() { Travel::Browser } else { Travel::Nowhere }
}
