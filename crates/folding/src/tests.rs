use super::*;

#[test]
fn provider_rank_bounds_crossings_and_depth_budget() {
    let input = [0, 4, 0, 7, 1, 3, 2, 5, 3, 3, 6, 8, 7, 9];
    assert_eq!(merge_ranges(&input, 9, 8), [3, 0, 4, 1, 3, 6, 8]);
    assert_eq!(merge_ranges(&input, 9, 2), [3, 0, 4, 6, 8]);
    assert_eq!(merge_ranges(&input, 9, 0), [3]);
}

#[test]
fn unchanged_edits_and_uniform_shifts_have_constant_payloads() {
    let mut index = FoldingIndex::new(5000, false);
    index.replace(0, 0, &[0, 2].repeat(4000));
    assert_eq!(index.replace(1, 1, &[2]), [0, 0, 0]);
    assert_eq!(index.replace(0, 0, &[0]), [0, 0, 1]);
    assert_eq!(index.replace(0, 1, &[]), [0, 0, u32::MAX]);
    assert!(index.replace(9000, 0, &[1]).is_empty());
    assert_eq!(index.count(), 4000);
}

#[test]
fn splice_matches_a_fresh_index_across_marker_and_indentation_edits() {
    let mut seed = 17_u32;
    let mut random = |n| {
        seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
        (seed as usize >> 8) % n
    };
    for off_side in [true, false] {
        for limit in [3, 5000] {
            let mut index = FoldingIndex::new(limit, off_side);
            let mut lines = Vec::new();
            let mut view: Vec<Span> = Vec::new();
            for step in 0..2000 {
                let at = random(lines.len() + 1);
                let removed = random((lines.len() - at).min(6) + 1);
                let facts: Vec<_> = (0..random(7))
                    .map(|_| {
                        [0, 0, 1, 2, 4, BLANK, OPEN, CLOSE, OPEN | 2, CLOSE | 4]
                            [random(if step < 800 { 6 } else { 10 })]
                    })
                    .collect();
                lines.splice(at..at + removed, facts.iter().copied());
                let patch = index.replace(at, removed, &facts);
                let first = patch[0] as usize;
                let after = first + patch[1] as usize;
                for span in &mut view[after..] {
                    *span = span.shift(i64::from(patch[2] as i32));
                }
                view.splice(
                    first..after,
                    patch[3..].chunks_exact(2).map(|p| Span {
                        start: p[0],
                        end: p[1],
                    }),
                );
                let mut fresh = FoldingIndex::new(limit, off_side);
                fresh.replace(0, 0, &lines);
                assert_eq!(index.ranges, fresh.ranges, "step {step}");
                assert_eq!(
                    view,
                    fresh.limited.as_deref().unwrap_or(&fresh.ranges),
                    "step {step}"
                );
            }
        }
    }
}

// The tree stores subtree maximum ends. Both indexes answer the innermost
// containing interval and support changing a single endpoint in place.
#[test]
#[ignore = "manual performance comparison"]
fn compare_compact_and_tree_indexes() {
    use std::hint::black_box;
    use std::time::Instant;

    fn median(mut run: impl FnMut()) -> u128 {
        let mut elapsed = Vec::new();
        for i in 0..41 {
            let start = Instant::now();
            run();
            if i >= 10 {
                elapsed.push(start.elapsed().as_nanos());
            }
        }
        elapsed.sort_unstable();
        elapsed[15]
    }
    let input = scan(&[0, 2, 4, 2, 4].repeat(2000), 0, false);
    let leaves = input.len().next_power_of_two();
    let build = || {
        let mut tree = vec![0; leaves * 2];
        for (index, span) in input.iter().enumerate() {
            tree[index + leaves] = span.end;
        }
        for i in (1..leaves).rev() {
            tree[i] = tree[i * 2].max(tree[i * 2 + 1]);
        }
        tree
    };
    let query = |tree: &[u32], row| {
        let mut pos = leaves + input.partition_point(|s| s.start <= row);
        while pos > 1 {
            if pos % 2 == 1 {
                pos -= 1;
                if tree[pos] >= row {
                    while pos < leaves {
                        pos = pos * 2 + usize::from(tree[pos * 2 + 1] >= row);
                    }
                    return Some(pos - leaves);
                }
            }
            pos /= 2;
        }
        None
    };
    let compact = |row| {
        let limit = input.partition_point(|s| s.start <= row);
        input[..limit].iter().rposition(|s| s.end >= row)
    };
    let mut tree = build();
    let mut spans = input.clone();
    for row in 0..10000 {
        assert_eq!(compact(row), query(&tree, row));
    }
    let array_build = median(|| {
        black_box(input.clone());
    });
    let tree_build = median(|| {
        black_box((input.clone(), build()));
    });
    let array_query = median(|| {
        for row in 0..10000 {
            black_box(compact(row));
        }
    });
    let tree_query = median(|| {
        for row in 0..10000 {
            black_box(query(&tree, row));
        }
    });
    let array_update = median(|| {
        for i in (1..spans.len()).step_by(3) {
            spans[i].end ^= 1;
            black_box(&spans);
        }
    });
    let tree_update = median(|| {
        for i in (1..spans.len()).step_by(3) {
            let mut pos = leaves + i;
            tree[pos] ^= 1;
            while pos > 1 {
                pos /= 2;
                tree[pos] = tree[pos * 2].max(tree[pos * 2 + 1]);
            }
            black_box(&tree);
        }
    });
    let bytes = size_of_val(input.as_slice());
    let extra = size_of_val(tree.as_slice());
    println!("index bytes, build ns, 10k queries ns, 2k endpoint edits ns");
    println!("compact {bytes} {array_build} {array_query} {array_update}");
    println!(
        "tree {} {tree_build} {tree_query} {tree_update}",
        bytes + extra
    );
}

#[test]
fn region_repairs_stop_at_unaffected_boundaries() {
    let mut index = FoldingIndex::new(5000, true);
    let block = [OPEN, 0, 2, 0, 2, CLOSE];
    index.replace(0, 0, &block.repeat(1000));
    index.replace(3002, 1, &[4]);
    assert_eq!(index.scanned, 2);
    index.replace(3003, 0, &[OPEN, 0, CLOSE]);
    assert_eq!(index.scanned, 9);
    index.replace(3003, 3, &[]);
    assert_eq!(index.scanned, 6);
    index.replace(3000, 1, &[0]);
    assert_eq!(index.ranges, scan(&index.lines, 0, true));
    index.replace(3000, 1, &[OPEN]);
    assert_eq!(index.ranges, scan(&index.lines, 0, true));
}
