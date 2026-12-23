pub mod address;
pub mod core;
pub mod page;
pub mod phone;
pub mod vault;
pub mod wipe;

#[cfg(test)]
mod tests;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}
