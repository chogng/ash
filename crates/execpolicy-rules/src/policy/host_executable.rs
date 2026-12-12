use super::ExecutablePaths;
use crate::PrefixRule;
use ash_utils_absolute_path::AbsolutePathBuf;
use std::path::Path;

pub(super) struct HostProgram {
    pub(super) path: AbsolutePathBuf,
    pub(super) name: String,
}

impl HostProgram {
    pub(super) fn resolve(spelling: &str) -> Option<Self> {
        let candidate = Path::new(spelling);
        if !candidate.is_absolute() {
            return None;
        }
        let path = AbsolutePathBuf::from_absolute(candidate).ok()?;
        let file = path.file_name()?.to_str()?;
        #[cfg(windows)]
        let name = {
            let lower = file.to_ascii_lowercase();
            match lower.rsplit_once('.') {
                Some((stem, "exe" | "bat" | "com" | "cmd")) if !stem.is_empty() => stem.to_owned(),
                _ => lower,
            }
        };
        #[cfg(not(windows))]
        let name = file.to_owned();
        Some(Self { path, name })
    }

    pub(super) fn permits(&self, paths: &ExecutablePaths, rule: &PrefixRule) -> bool {
        // Canonical comparison can match two spellings with different path declarations.
        rule.matches_program(&self.name)
            && [&self.name, &rule.program].into_iter().all(|name| {
                paths
                    .get(name)
                    .is_none_or(|allowed| allowed.contains(&self.path))
            })
    }
}
