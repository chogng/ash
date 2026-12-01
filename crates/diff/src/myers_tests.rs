use super::{Edit, edits};
use crate::{DiffCancellation, DiffError, DiffLimits, NeverCancel};
use std::sync::atomic::{AtomicUsize, Ordering};

struct CancelAfter {
    calls: AtomicUsize,
    allowed_calls: usize,
}

impl DiffCancellation for CancelAfter {
    fn is_cancelled(&self) -> bool {
        self.calls.fetch_add(1, Ordering::Relaxed) >= self.allowed_calls
    }
}

#[test]
fn exhaustive_small_sequences_produce_a_shortest_ordered_edit_script() {
    let sequences = binary_sequences(5);
    for old in &sequences {
        for new in &sequences {
            let script = edits(old, new, DiffLimits::default(), &NeverCancel).unwrap();
            assert_script_reconstructs(old, new, &script);
            assert_eq!(
                script
                    .iter()
                    .filter(|edit| !matches!(edit, Edit::Equal { .. }))
                    .count(),
                reference_edit_distance(old, new),
                "old={old:?}, new={new:?}, script={script:?}"
            );
        }
    }
}

#[test]
fn empty_side_respects_the_edit_distance_limit() {
    let limits = DiffLimits::default().with_max_edit_distance(0);

    assert_eq!(
        edits(&[] as &[u8], &[1], limits, &NeverCancel),
        Err(DiffError::EditDistanceLimit { limit: 0 })
    );
    assert_eq!(
        edits(&[1], &[] as &[u8], limits, &NeverCancel),
        Err(DiffError::EditDistanceLimit { limit: 0 })
    );
}

#[test]
fn wholesale_replacement_keeps_limit_errors_and_finds_a_late_match() {
    let old = vec![0; 80];
    let mut new = vec![1; 80];
    let exact_limits = DiffLimits::default()
        .with_max_edit_distance(160)
        .with_max_trace_cells(161 * 161);
    assert_eq!(
        super::distance(&old, &new, exact_limits, &NeverCancel),
        Ok(160)
    );
    let script = edits(&old, &new, exact_limits, &NeverCancel).unwrap();
    assert_script_reconstructs(&old, &new, &script);
    assert_eq!(script.len(), 160);
    assert!(
        script[..80]
            .iter()
            .all(|e| matches!(e, Edit::Delete { .. }))
    );
    for (limits, expected) in [
        (
            DiffLimits::default().with_max_edit_distance(159),
            DiffError::EditDistanceLimit { limit: 159 },
        ),
        (
            DiffLimits::default().with_max_trace_cells(160 * 160),
            DiffError::TraceLimit { limit: 160 * 160 },
        ),
    ] {
        assert_eq!(
            edits(&old, &new, limits, &NeverCancel),
            Err(expected.clone())
        );
        assert_eq!(
            super::distance(&old, &new, limits, &NeverCancel),
            Err(expected)
        );
    }
    new[70] = 0;
    let script = edits(&old, &new, DiffLimits::default(), &NeverCancel).unwrap();
    assert_script_reconstructs(&old, &new, &script);
    assert!(script.contains(&Edit::Equal { old: 0, new: 70 }));
    assert_eq!(
        super::distance(&old, &new, DiffLimits::default(), &NeverCancel),
        Ok(158)
    );
}

#[test]
fn empty_side_observes_cancellation_while_building_the_edit_script() {
    for (old, new) in [(Vec::new(), vec![1; 2_048]), (vec![1; 2_048], Vec::new())] {
        let cancellation = CancelAfter {
            calls: AtomicUsize::new(0),
            allowed_calls: 1,
        };
        assert_eq!(
            edits(&old, &new, DiffLimits::default(), &cancellation),
            Err(DiffError::Cancelled)
        );
    }
}

#[test]
fn disjoint_scan_can_be_cancelled_while_indexing_or_probing() {
    let old = (0..1024).collect::<Vec<_>>();
    let new = (1024..2048).collect::<Vec<_>>();
    for allowed_calls in [1, 5] {
        let cancellation = CancelAfter {
            calls: AtomicUsize::new(0),
            allowed_calls,
        };
        assert_eq!(
            super::disjoint(&old, &new, &cancellation),
            Err(DiffError::Cancelled)
        );
    }
}

fn binary_sequences(maximum_length: usize) -> Vec<Vec<u8>> {
    let mut sequences = Vec::new();
    for length in 0..=maximum_length {
        for bits in 0..(1usize << length) {
            sequences.push(
                (0..length)
                    .map(|position| ((bits >> position) & 1) as u8)
                    .collect(),
            );
        }
    }
    sequences
}

fn assert_script_reconstructs(old: &[u8], new: &[u8], script: &[Edit]) {
    let mut old_cursor = 0;
    let mut new_cursor = 0;
    for edit in script {
        match *edit {
            Edit::Equal {
                old: old_index,
                new: new_index,
            } => {
                assert_eq!((old_index, new_index), (old_cursor, new_cursor));
                assert_eq!(old[old_index], new[new_index]);
                old_cursor += 1;
                new_cursor += 1;
            }
            Edit::Delete { old: old_index } => {
                assert_eq!(old_index, old_cursor);
                old_cursor += 1;
            }
            Edit::Insert { new: new_index } => {
                assert_eq!(new_index, new_cursor);
                new_cursor += 1;
            }
        }
    }
    assert_eq!(old_cursor, old.len());
    assert_eq!(new_cursor, new.len());
}

fn reference_edit_distance(old: &[u8], new: &[u8]) -> usize {
    let mut previous = (0..=new.len()).collect::<Vec<_>>();
    for (old_index, old_value) in old.iter().enumerate() {
        let mut current = vec![old_index + 1; new.len() + 1];
        for (new_index, new_value) in new.iter().enumerate() {
            current[new_index + 1] = if old_value == new_value {
                previous[new_index]
            } else {
                1 + previous[new_index + 1].min(current[new_index])
            };
        }
        previous = current;
    }
    previous[new.len()]
}

#[test]
fn sparse_changes_keep_only_reachable_trace_diagonals() {
    let old = (0..2_000)
        .map(|index| (index % 251) as u8)
        .collect::<Vec<_>>();
    let mut new = old.clone();
    for index in (0..2_000).step_by(80) {
        new[index] = 255;
    }
    // The input passes the 8,001-cell size check. Depth 50 costs 2,601 cells
    // under the trace budget even though reconstruction only needs earlier layers.
    let limits = DiffLimits::default().with_max_trace_cells(20_000);
    let script = edits(&old, &new, limits, &NeverCancel).unwrap();
    assert_script_reconstructs(&old, &new, &script);
    assert_eq!(
        script
            .iter()
            .filter(|edit| !matches!(edit, Edit::Equal { .. }))
            .count(),
        50
    );
    assert_eq!(
        edits(
            &[1, 2],
            &[3, 4],
            DiffLimits::default().with_max_trace_cells(9),
            &NeverCancel
        ),
        Err(DiffError::TraceLimit { limit: 9 })
    );
}
