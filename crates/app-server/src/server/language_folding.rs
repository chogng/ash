//! Last completed LSP fold result for one open document in one connection.
use std::sync::Arc;
use std::sync::Mutex;

use ash_app_server_protocol::protocol::language::LanguageFoldingRangeDto as Fold;
use ash_app_server_protocol::protocol::language::LanguageFoldingRangesResult;
use ash_app_server_protocol::protocol::language::LanguageFoldingSplice;

#[derive(Default, Clone)]
pub(crate) struct FoldingResults(Arc<Mutex<Option<Snapshot>>>);

struct Snapshot {
    id: String,
    revision: u64,
    ranges: Vec<Fold>,
}

impl FoldingResults {
    pub(crate) fn publish(
        &self,
        revision: u64,
        previous_id: Option<&str>,
        ranges: Vec<Fold>,
    ) -> LanguageFoldingRangesResult {
        let mut slot = self
            .0
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        let mut bytes = [0; 16];
        if slot.as_ref().is_some_and(|old| old.revision > revision)
            || getrandom::getrandom(&mut bytes).is_err()
        {
            return LanguageFoldingRangesResult {
                revision,
                ranges,
                result_id: None,
                splice: None,
            };
        }
        let id = format!("{:032x}", u128::from_le_bytes(bytes));
        let patch = slot
            .as_ref()
            .filter(|old| Some(old.id.as_str()) == previous_id)
            .and_then(|old| difference(&old.ranges, &ranges));
        let items = patch.as_ref().map_or_else(
            || ranges.clone(),
            |(len, edit)| ranges[edit.start as usize..edit.start as usize + len].to_vec(),
        );
        *slot = Some(Snapshot {
            id: id.clone(),
            revision,
            ranges,
        });
        LanguageFoldingRangesResult {
            revision,
            ranges: items,
            result_id: Some(id),
            splice: patch.map(|(_, edit)| edit),
        }
    }
}

fn difference(old: &[Fold], new: &[Fold]) -> Option<(usize, LanguageFoldingSplice)> {
    let start = old.iter().zip(new).take_while(|(a, b)| a == b).count();
    let tail = old[start..].iter().rev().zip(new[start..].iter().rev());
    let shift = tail.clone().next().map_or(0, |(a, b)| {
        i64::from(b.start_line_index) - i64::from(a.start_line_index)
    });
    let suffix = tail
        .take_while(|(a, b)| {
            a.kind == b.kind
                && a.collapsed_text == b.collapsed_text
                && i64::from(b.start_line_index) - i64::from(a.start_line_index) == shift
                && i64::from(b.end_line_index) - i64::from(a.end_line_index) == shift
        })
        .count();
    if start + suffix == 0 && !new.is_empty() {
        return None;
    }
    Some((
        new.len() - start - suffix,
        LanguageFoldingSplice {
            start: start.try_into().ok()?,
            delete_count: (old.len() - start - suffix).try_into().ok()?,
            suffix_shift: if suffix == 0 {
                0
            } else {
                shift.try_into().ok()?
            },
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fold(start: u32) -> Fold {
        Fold {
            start_line_index: start,
            end_line_index: start + 2,
            kind: None,
            collapsed_text: None,
        }
    }

    #[test]
    fn folding_result_splice_is_scoped_and_recovers_from_late_replies() {
        let cache = FoldingResults::default();
        let first = cache.publish(1, None, vec![fold(1), fold(5), fold(9)]);
        let base = first.result_id.as_deref();
        assert!(first.splice.is_none());
        let next = cache.publish(3, base, vec![fold(1), fold(12)]);
        assert!(next.ranges.is_empty());
        assert_eq!(
            next.splice.unwrap(),
            LanguageFoldingSplice {
                start: 1,
                delete_count: 1,
                suffix_shift: 3
            }
        );
        assert!(cache.publish(2, base, vec![fold(4)]).result_id.is_none());
        let unchanged = cache.publish(4, next.result_id.as_deref(), vec![fold(1), fold(12)]);
        assert!(unchanged.ranges.is_empty());
        assert_eq!(unchanged.splice.unwrap().delete_count, 0);
        assert!(cache.publish(5, base, vec![fold(1)]).splice.is_none());
        assert!(
            FoldingResults::default()
                .publish(5, base, vec![fold(1)])
                .splice
                .is_none()
        );
    }
}
