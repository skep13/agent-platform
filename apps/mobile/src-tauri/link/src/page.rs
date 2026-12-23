use crate::hex;
use std::sync::{Mutex, MutexGuard};

const LONGEST_WAIT_MS: u32 = 15_000;

#[derive(Default)]
pub struct PageKey(Mutex<Option<String>>);

impl PageKey {
    fn held(&self) -> MutexGuard<'_, Option<String>> {
        self.0.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    pub fn renew(&self) -> Result<(), String> {
        let mut held = self.held();
        *held = None;
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|error| format!("This phone could not make a random number: {error}"))?;
        *held = Some(hex(&key));
        Ok(())
    }

    pub fn is(&self, given: &str) -> bool {
        self.held().as_deref() == Some(given)
    }

    pub fn script_that_gives_it(&self, name: &str) -> Option<String> {
        self.held().as_ref().map(|key| format!("window.{name}?.give(\"{key}\");"))
    }
}

pub fn script_that_waits_for_a_key(name: &str) -> String {
    format!(
        r#"if (window.top === window) {{
  let give;
  const given = new Promise((resolve) => {{ give = resolve; }});
  const tooLate = () => new Promise((_, refuse) => setTimeout(() => refuse(new Error("The app did not answer this page. Try again.")), {LONGEST_WAIT_MS}));
  Object.defineProperty(window, "{name}", {{ value: Object.freeze({{ give, key: () => Promise.race([given, tooLate()]) }}) }});
}}"#
    )
}
