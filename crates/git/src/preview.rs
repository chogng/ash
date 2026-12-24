//! Lossless display deltas for already authorized Git blob/worktree pairs.

use ash_diff::editor_line_spans;
use sha2::Digest;
use sha2::Sha256;
use std::borrow::Cow;

/// Lossless edits against an immutable, content-addressed text baseline.
#[derive(Clone)]
pub struct GitPreviewDelta {
    pub baseline_id: String,
    pub edits: Vec<GitPreviewEdit>,
    pub crlf: bool,
    pub trim_compatible: bool,
}

/// Replace a half-open interval of original lines. None inserts zero lines.
#[derive(Clone)]
pub struct GitPreviewEdit {
    pub start: u32,
    pub end: u32,
    pub replacement: Option<String>,
}

fn lf(text: &str) -> Option<Cow<'_, str>> {
    if !text.contains('\r') {
        return Some(Cow::Borrowed(text));
    }
    let normalized = text.replace("\r\n", "\n");
    // Keep the original two-text transport for mixed or legacy line endings.
    (!normalized.contains('\r')
        && normalized.len() + normalized.matches('\n').count() == text.len())
    .then_some(Cow::Owned(normalized))
}

impl GitPreviewDelta {
    /// Reuse the matcher result only if its input line IDs are provably unchanged.
    /// Both the old and new unmatched lines must still map to ID zero, including
    /// in trim mode. Check every gap against the actual bytes read this request.
    pub(crate) fn refresh(&self, before: &str, after: &str) -> Option<Self> {
        if self.crlf
            || after.len() > ash_diff::DiffLimits::default().max_input_bytes_per_side()
            || before.contains('\r')
            || after.contains('\r')
        {
            return None;
        }
        let mut original = before.split('\n');
        let mut target = after.split('\n');
        let mut left = 0;
        let mut updates = Vec::new();
        for (i, edit) in self.edits.iter().enumerate() {
            for _ in left..edit.start {
                if original.next()? != target.next()? {
                    return None;
                }
            }
            for _ in edit.start..edit.end {
                original.next()?;
            }
            left = edit.end;
            let Some(previous) = &edit.replacement else {
                continue;
            };
            let mut offset = 0;
            for line in previous.split('\n') {
                let current = target.next()?;
                if line != current {
                    // Bound whole-baseline searches. A substring match is enough
                    // to decline the shortcut, even if it isn't a complete line.
                    let edge = |c: char| c.is_whitespace() || c == '\u{feff}';
                    if updates.len() == 2
                        || before.contains(line.trim_matches(edge))
                        || before.contains(current.trim_matches(edge))
                    {
                        return None;
                    }
                    updates.push((i, offset..offset + line.len(), current));
                }
                offset += line.len() + 1;
            }
        }
        if !original.eq(target) {
            return None;
        }
        let mut next = self.clone();
        for (i, range, line) in updates.into_iter().rev() {
            next.edits[i]
                .replacement
                .as_mut()?
                .replace_range(range, line);
        }
        next.is_compact(after.len()).then_some(next)
    }

    fn is_compact(&self, bytes: usize) -> bool {
        self.edits.len() <= 1
            || self
                .edits
                .iter()
                .map(|e| 56 + e.replacement.as_ref().map_or(0, String::len))
                .sum::<usize>()
                <= bytes
    }

    pub(crate) fn baseline_id(before: &str) -> String {
        format!("{:x}", Sha256::digest(before.as_bytes()))
    }

    /// Match immutable contents with the same bounded matcher as the editor
    /// worker. Inconclusive or expensive deltas use the full-text transport.
    pub fn between(original: &str, modified: &str) -> Option<Self> {
        Self::for_baseline(Self::baseline_id(original), original, modified)
    }

    pub(crate) fn for_baseline(
        baseline_id: String,
        original: &str,
        modified: &str,
    ) -> Option<Self> {
        let before = lf(original)?;
        let after = lf(modified)?;
        let spans = editor_line_spans(&before, &after, false)?;
        // Bound per-edit JSON and allocation overhead independently of input size.
        if spans.len() > 4096 {
            return None;
        }
        let mut edits = Vec::with_capacity(spans.len());
        let mut lines = after.split('\n').enumerate().peekable();
        for &[start, end, from, to] in &spans {
            while lines.peek().is_some_and(|(i, _)| *i < from as usize) {
                lines.next();
            }
            let replacement = if from == to {
                None
            } else {
                let mut value = String::new();
                for i in from..to {
                    if i != from {
                        value.push('\n');
                    }
                    value.push_str(lines.next()?.1);
                }
                Some(value)
            };
            edits.push(GitPreviewEdit {
                start,
                end,
                replacement,
            });
        }
        let mut delta = Self {
            baseline_id,
            edits,
            crlf: modified.contains('\r'),
            trim_compatible: false,
        };
        if !delta.is_compact(modified.len()) {
            return None;
        }
        // The editor's whitespace setting is per language. Only reuse the raw
        // alignment in trim mode if it is identical under that policy too.
        delta.trim_compatible = before.split('\n').chain(after.split('\n')).all(|line| {
            let edge = |c: char| c.is_whitespace() || c == '\u{feff}';
            !line.starts_with(edge) && !line.ends_with(edge)
        }) || editor_line_spans(&before, &after, true)
            .is_some_and(|trimmed| trimmed == spans);
        Some(delta)
    }
}

#[cfg(test)]
#[path = "preview_tests.rs"]
mod tests;
