use crate::{
    address::CoreAddress,
    core::{CoreClient, Standing},
    vault::{Pairing, Vault},
    wipe::{left_behind, WipeStep},
};
use serde::Deserialize;
use url::Url;

const CONFIRM_FIRST: &str = "This address is not encrypted. Say yes to that first.";
const ALREADY_PAIRED: &str = "This phone is already paired. Sign out first.";
const NOT_PAIRED: &str = "This phone is not paired.";
const REFUSED: &str = "The core no longer knows this phone. Sign out here, then pair it again.";
const UNPROVEN: &str = "What answers at this address could not prove that it is your core, so nothing was sent to it. If this is your home network, the core may have removed this phone: sign out here, then pair it again.";
const DAMAGED: &str = "What this phone kept about its core cannot be read. Sign out here, then pair it again.";
const TOKEN_STILL_WORKS: &str = "The core did not confirm that this phone's token has ended. If the computer still lists it, end it there, with annex token revoke or under Phone app.";
const KEPT_ENTRY: &str = "the address and token of your core";

pub struct Phone<V: Vault> {
    vault: V,
    client: CoreClient,
}

#[derive(Debug, PartialEq)]
pub enum Opening {
    NotPaired,
    Page { address: CoreAddress, url: Url },
    Problem { address: Option<String>, text: String },
}

#[derive(Debug, PartialEq)]
pub struct SignedOut {
    pub was_paired: bool,
    pub token_ended: bool,
    pub left_behind: Vec<&'static str>,
}

impl SignedOut {
    pub fn warning(&self) -> Option<String> {
        let on_the_phone = (!self.left_behind.is_empty()).then(|| format!("This phone could not wipe {}.", self.left_behind.join(", ")));
        let at_the_core = (self.was_paired && !self.token_ended).then(|| TOKEN_STILL_WORKS.to_string());
        let said: Vec<String> = on_the_phone.into_iter().chain(at_the_core).collect();
        (!said.is_empty()).then(|| said.join(" "))
    }
}

#[derive(Debug, PartialEq, Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Notice {
    Approval,
    Finished,
    Failed,
}

impl Notice {
    pub fn text(self) -> &'static str {
        match self {
            Notice::Approval => "Approval requested",
            Notice::Finished => "Task finished",
            Notice::Failed => "Task failed",
        }
    }
}

impl<V: Vault> Phone<V> {
    pub fn new(vault: V) -> Self {
        Phone::with_client(vault, CoreClient::default())
    }

    pub(crate) fn with_client(vault: V, client: CoreClient) -> Self {
        Phone { vault, client }
    }

    pub fn pairing(&self) -> Result<Option<Pairing>, String> {
        let Some(kept) = self.vault.read()? else { return Ok(None) };
        serde_json::from_str(&kept).map(Some).map_err(|_| DAMAGED.to_string())
    }

    pub fn address(&self) -> Option<CoreAddress> {
        self.pairing().ok().flatten().and_then(|pairing| CoreAddress::read(&pairing.address).ok())
    }

    pub fn pair(&self, address: &str, code: &str, accepts_unencrypted: bool) -> Result<(), String> {
        let address = CoreAddress::read(address)?;
        if !address.is_encrypted() && !accepts_unencrypted {
            return Err(CONFIRM_FIRST.into());
        }
        if self.vault.read()?.is_some() {
            return Err(ALREADY_PAIRED.into());
        }
        let made = self.client.pair(&address, code)?;
        let kept = self.keep(&Pairing { address: address.origin(), name: made.name, token: made.token.clone(), notifications: false });
        if kept.is_err() {
            self.client.unpair(&address, &made.token);
        }
        kept
    }

    pub fn open(&self) -> Opening {
        let pairing = match self.pairing() {
            Ok(Some(pairing)) => pairing,
            Ok(None) => return Opening::NotPaired,
            Err(text) => return Opening::Problem { address: None, text },
        };
        let problem = |text: String| Opening::Problem { address: Some(pairing.address.clone()), text };
        let Ok(address) = CoreAddress::read(&pairing.address) else { return problem(DAMAGED.into()) };
        match self.client.standing(&address, &pairing.token) {
            Standing::Known => Opening::Page { url: address.sign_in_page(&pairing.token), address },
            Standing::Refused => problem(REFUSED.into()),
            Standing::Unproven => problem(UNPROVEN.into()),
            Standing::Unreachable(why) => problem(why),
        }
    }

    pub fn sign_out<'a>(&'a self, web_data: Vec<WipeStep<'a>>) -> SignedOut {
        let pairing = self.pairing().ok().flatten();
        let kept_entry = WipeStep::new(KEPT_ENTRY, || self.vault.clear());
        let left_behind = left_behind(std::iter::once(kept_entry).chain(web_data));
        let token_ended = pairing.as_ref().is_some_and(|pairing| CoreAddress::read(&pairing.address).is_ok_and(|address| self.client.unpair(&address, &pairing.token)));
        SignedOut { was_paired: pairing.is_some(), token_ended, left_behind }
    }

    pub fn set_notifications(&self, wanted: bool) -> Result<(), String> {
        let pairing = self.pairing()?.ok_or(NOT_PAIRED)?;
        self.keep(&Pairing { notifications: wanted, ..pairing })
    }

    pub fn wants_notifications(&self) -> bool {
        self.pairing().ok().flatten().is_some_and(|pairing| pairing.notifications)
    }

    fn keep(&self, pairing: &Pairing) -> Result<(), String> {
        let text = serde_json::to_string(pairing).map_err(|error| error.to_string())?;
        self.vault.write(&text)
    }
}
