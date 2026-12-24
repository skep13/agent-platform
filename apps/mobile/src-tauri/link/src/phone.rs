use crate::{
    address::CoreAddress,
    core::{CoreClient, Standing},
    vault::{Pairing, Vault},
    wipe::{left_behind, WipeStep},
};
use serde::Deserialize;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use url::Url;

const CONFIRM_FIRST: &str = "This address is not encrypted. Say yes to that first.";
const ALREADY_PAIRED: &str = "This phone is already paired. Sign out first.";
const NOT_PAIRED: &str = "This phone is not paired.";
const REFUSED: &str = "The core no longer knows this phone. Sign out here, then pair it again.";
const UNPROVEN: &str = "What answers at this address could not prove that it is your core, so nothing was sent to it. If this is your home network, the core may have removed this phone: sign out here, then pair it again.";
const DAMAGED: &str = "What this phone kept about its core cannot be read. Sign out here, then pair it again.";
pub const TOKEN_MAY_STILL_WORK: &str = "This phone's token may still be valid: the core did not confirm that it has ended. End it on the computer, in the list under Phone app or with annex token revoke.";
const TOKEN_MAY_STILL_WORK_NOTE: &str = "the token may still work";
const KEPT_ENTRY: &str = "the address and token of your core";

pub struct Phone<V: Vault> {
    vault: V,
    client: CoreClient,
    token_may_still_work: AtomicBool,
}

enum Kept {
    Nothing,
    Note,
    Pairing(Pairing),
}

#[derive(Debug, PartialEq)]
pub enum Opening {
    NotPaired,
    TokenMayStillWork,
    Page { address: CoreAddress, url: Url },
    Problem { address: Option<String>, text: String },
}

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Token {
    NeverHeld,
    Ended,
    MayStillWork,
}

#[derive(Debug, PartialEq)]
pub struct SignedOut {
    pub token: Token,
    pub left_behind: Vec<&'static str>,
}

impl SignedOut {
    pub fn warning(&self) -> Option<String> {
        let on_the_phone = (!self.left_behind.is_empty()).then(|| format!("This phone could not wipe {}.", self.left_behind.join(", ")));
        let at_the_core = (self.token == Token::MayStillWork).then(|| TOKEN_MAY_STILL_WORK.to_string());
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
        Phone { vault, client, token_may_still_work: AtomicBool::new(false) }
    }

    fn kept(&self) -> Result<Kept, String> {
        match self.vault.read()? {
            None if self.token_may_still_work.load(SeqCst) => Ok(Kept::Note),
            None => Ok(Kept::Nothing),
            Some(text) if text == TOKEN_MAY_STILL_WORK_NOTE => Ok(Kept::Note),
            Some(text) => serde_json::from_str(&text).map(Kept::Pairing).map_err(|_| DAMAGED.to_string()),
        }
    }

    pub fn pairing(&self) -> Result<Option<Pairing>, String> {
        Ok(match self.kept()? {
            Kept::Pairing(pairing) => Some(pairing),
            Kept::Nothing | Kept::Note => None,
        })
    }

    pub fn address(&self) -> Option<CoreAddress> {
        self.pairing().ok().flatten().and_then(|pairing| CoreAddress::read(&pairing.address).ok())
    }

    pub fn pair(&self, address: &str, code: &str, accepts_unencrypted: bool) -> Result<(), String> {
        let address = CoreAddress::read(address)?;
        if !address.is_encrypted() && !accepts_unencrypted {
            return Err(CONFIRM_FIRST.into());
        }
        match self.kept()? {
            Kept::Nothing => {}
            Kept::Note => return Err(TOKEN_MAY_STILL_WORK.into()),
            Kept::Pairing(_) => return Err(ALREADY_PAIRED.into()),
        }
        let made = self.client.pair(&address, code)?;
        let kept = self.keep(&Pairing { address: address.origin(), name: made.name, token: made.token.clone(), notifications: false });
        if kept.is_err() {
            self.client.unpair(&address, &made.token);
        }
        kept
    }

    pub fn open(&self) -> Opening {
        let pairing = match self.kept() {
            Ok(Kept::Pairing(pairing)) => pairing,
            Ok(Kept::Note) => return Opening::TokenMayStillWork,
            Ok(Kept::Nothing) => return Opening::NotPaired,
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
        let kept = self.kept();
        let may_have_held_a_token = !matches!(kept, Ok(Kept::Nothing));
        let mut is_entry_gone = false;
        let kept_entry = WipeStep::new(KEPT_ENTRY, || {
            let cleared = self.vault.clear();
            is_entry_gone = cleared.is_ok();
            if may_have_held_a_token {
                self.warn_of_the_token(is_entry_gone);
            }
            cleared
        });
        let left_behind = left_behind(std::iter::once(kept_entry).chain(web_data));
        if !may_have_held_a_token {
            return SignedOut { token: Token::NeverHeld, left_behind };
        }
        let is_ended = kept.is_ok_and(|kept| matches!(kept, Kept::Pairing(pairing) if self.end_token(&pairing)));
        if !is_ended {
            return SignedOut { token: Token::MayStillWork, left_behind };
        }
        self.token_may_still_work.store(false, SeqCst);
        if is_entry_gone {
            log_failure("remove its note about the token", self.vault.clear());
        }
        SignedOut { token: Token::Ended, left_behind }
    }

    pub fn dismiss_warning(&self) -> Result<(), String> {
        if let Ok(Kept::Note) = self.kept() {
            self.vault.clear()?;
        }
        self.token_may_still_work.store(false, SeqCst);
        Ok(())
    }

    fn end_token(&self, pairing: &Pairing) -> bool {
        CoreAddress::read(&pairing.address).is_ok_and(|address| self.client.unpair(&address, &pairing.token))
    }

    fn warn_of_the_token(&self, is_entry_gone: bool) {
        self.token_may_still_work.store(true, SeqCst);
        if is_entry_gone {
            log_failure("keep a note about the token", self.vault.write(TOKEN_MAY_STILL_WORK_NOTE));
        }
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

fn log_failure(what: &str, result: Result<(), String>) {
    if let Err(why) = result {
        eprintln!("The phone could not {what}: {why}");
    }
}
