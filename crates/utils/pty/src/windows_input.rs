//! Windows console key encoding for both the direct and restricted launchers.

#[derive(Default)]
pub struct WindowsTtyInputNormalizer {
    after_return: bool,
}

impl WindowsTtyInputNormalizer {
    /// A CRLF pair represents one Enter even if it spans multiple writes.
    pub fn normalize(&mut self, bytes: &[u8]) -> Vec<u8> {
        bytes
            .iter()
            .copied()
            .filter_map(|key| {
                let follows_return = std::mem::replace(&mut self.after_return, key == b'\r');
                match key {
                    b'\n' if follows_return => None,
                    b'\n' => Some(b'\r'),
                    8 => Some(127),
                    other => Some(other),
                }
            })
            .collect()
    }
}

#[cfg(test)]
#[path = "windows_input_tests.rs"]
mod tests;
