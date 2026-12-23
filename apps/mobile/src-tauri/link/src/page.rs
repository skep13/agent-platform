use crate::hex;

pub struct PageKey(String);

impl PageKey {
    pub fn new() -> Result<Self, String> {
        let mut key = [0u8; 32];
        getrandom::fill(&mut key).map_err(|error| format!("This phone could not make a random number: {error}"))?;
        Ok(PageKey(hex(&key)))
    }

    pub fn is(&self, given: &str) -> bool {
        self.0 == given
    }

    pub fn script_for_the_top_page(&self, name: &str) -> String {
        format!("if (window.top === window) Object.defineProperty(window, \"{name}\", {{ value: \"{}\" }});", self.0)
    }
}
