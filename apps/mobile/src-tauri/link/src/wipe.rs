pub struct WipeStep<'a> {
    pub what: &'static str,
    run: Box<dyn FnOnce() -> Result<(), String> + 'a>,
}

impl<'a> WipeStep<'a> {
    pub fn new(what: &'static str, run: impl FnOnce() -> Result<(), String> + 'a) -> Self {
        WipeStep { what, run: Box::new(run) }
    }

    fn is_left_behind(self) -> Option<&'static str> {
        let why = (self.run)().err()?;
        eprintln!("Signing out could not wipe {}: {why}", self.what);
        Some(self.what)
    }
}

pub fn left_behind<'a>(steps: impl IntoIterator<Item = WipeStep<'a>>) -> Vec<&'static str> {
    steps.into_iter().filter_map(WipeStep::is_left_behind).collect()
}
