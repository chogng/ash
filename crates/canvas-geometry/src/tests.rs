use kurbo::Shape;

use crate::Error;
use crate::Input;
use crate::contours;
use crate::intersections;
use crate::offset;

fn path(points: &[[f64; 2]], closed: bool) -> Vec<f64> {
    let mut rows = vec![f64::from(closed), points.len() as f64];
    for &[x, y] in points {
        rows.extend([x, y, x, y, x, y]);
    }
    rows
}

fn square(lo: f64, hi: f64) -> Vec<f64> {
    path(&[[lo, lo], [hi, lo], [hi, hi], [lo, hi]], true)
}

fn area(rows: &[f64]) -> f64 {
    let mut rows = rows;
    let mut sum = 0.;
    while !rows.is_empty() {
        let n = rows[0] as usize;
        let mut path = vec![1., 1., n as f64];
        path.extend_from_slice(&rows[1..1 + n * 6]);
        sum += Input(&path).path(100., 100.).unwrap().area();
        rows = &rows[1 + n * 6..];
    }
    sum.abs()
}

fn leaf(x: f64) -> Vec<f64> {
    let mut rows = vec![x, 0., 100., 100., 0., 0., 0., 0., 0., 0., 1.];
    rows.extend(square(0., 1.));
    rows.extend([0., 0.]);
    rows
}

#[test]
fn operand_order_scale_rotation_and_clipping() {
    for (op, expected) in [(1., 15000.), (2., 5000.), (3., 5000.), (4., 10000.)] {
        let mut rows = vec![5., 10., 100., 100., 90., op, 100., 100., 2.];
        rows.extend(leaf(0.));
        rows.extend(leaf(50.));
        let output = contours(&rows, false, &[]).unwrap();
        assert!((area(&output) - expected).abs() < 1e-6);
        if op == 2. {
            assert!(
                contours(&rows, false, &[60., 0., 40., 100.])
                    .unwrap()
                    .is_empty()
            );
        }
    }
    let mut rows = vec![0., 0., 100., 100., 0., 1., 200., 100., 1.];
    let mut child = leaf(0.);
    child[4] = 45.;
    rows.extend(child);
    assert!((area(&contours(&rows, false, &[]).unwrap()) - 5000.).abs() < 1e-6);
}

#[test]
fn offsets_preserve_holes_and_open_direction() {
    let mut ring = vec![2.];
    ring.extend(square(0., 1.));
    ring.extend(square(0.25, 0.75));
    for (amount, expected) in [(10., 13500.), (-10., 1500.), (-20., 0.)] {
        let rows = offset(&ring, 100., 100., amount, false, true).unwrap();
        assert!((area(&rows) - expected).abs() < 1e-6);
    }
    let mut line = vec![1.];
    line.extend(path(&[[0., 0.], [1., 0.]], false));
    for amount in [4., -4.] {
        let rows = offset(&line, 100., 100., amount, true, false).unwrap();
        assert_eq!(rows[0], -2.);
        assert_eq!(
            [rows[1], rows[2], rows[7], rows[8]],
            [0., -amount / 100., 1., -amount / 100.]
        );
    }
}

#[test]
fn dashes_are_bounded_and_square_caps_extend_outward() {
    let mut rows = vec![
        0., 0., 100., 100., 0., 0., 0., 0., 2., 2., 10., 10., 0., 1., 4., 0., 1.,
    ];
    rows.extend(path(&[[0., 0.], [1., 0.]], false));
    rows.push(0.);
    assert!((area(&contours(&rows, true, &[]).unwrap()) - 280.).abs() < 1e-5);
    rows[2] = 1e7;
    assert!(matches!(contours(&rows, true, &[]), Err(Error::Dashes)));
    assert!(contours(&rows[..10], false, &[]).is_err());
}

fn line(id: f64, [x, y]: [f64; 2], [a, b]: [f64; 2]) -> [f64; 10] {
    [id, id + 1., x, y, x, y, a, b, a, b]
}

#[test]
fn tangencies_split_only_the_opposite_edge_of_a_closed_network() {
    let right = line(1., [1., 0.], [1., 1.]);
    let bottom = line(2., [1., 1.], [0., 1.]);
    let left = [3., 0., 0., 1., 0., 1., 0., 0., 0., 0.];
    // The handles start out in document units and are stored relative to the box.
    for (handle, count) in [(800. / 3., 1), (800. / 3. + 1e-7, 2), (400., 2)] {
        let y = handle / 200.;
        let top = [0., 1., 0., 0., 0., y, 1., y, 1., 0.];
        for edges in [[top, right, bottom, left], [bottom, left, top, right]] {
            let hits = intersections(&edges, 200., 200.).unwrap();
            assert_eq!(hits.len(), count, "{hits:?}");
            for [i, t, j, u] in hits {
                assert_eq!((i, j), (0., 2.));
                let x = |v: f64| v * v * (3. - 2. * v);
                assert!((x(t) + x(u) - 1.).abs() < 1e-9);
                let s = if edges[0] == top { t } else { u };
                assert!((3. * y * s * (1. - s) - 1.).abs() < 1e-9);
            }
        }
    }
}

#[test]
fn crossings_exclude_shared_vertices_and_retain_overlap_limits() {
    let a = line(0., [0., 0.], [1., 0.]);
    let b = line(2., [0.5, -1.], [0.5, 1.]);
    let t = line(2., [0.5, 0.], [0.5, 1.]);
    let c = line(1., [1., 0.], [2., 0.]);
    let d = line(2., [0.5, 0.], [1.5, 0.]);
    assert_eq!(
        intersections(&[a, b], 100., 200.).unwrap(),
        vec![[0., 0.5, 1., 0.5]]
    );
    assert_eq!(intersections(&[a, t], 100., 200.).unwrap().len(), 1);
    assert!(intersections(&[a, c], 100., 200.).unwrap().is_empty());
    assert_eq!(intersections(&[a, d], 100., 200.).unwrap().len(), 2);
    let curve = [0., 1., 0., 0., 2., 1., -1., 1., 1., 0.];
    let hits = intersections(&[curve], 100., 200.).unwrap();
    assert_eq!(hits.len(), 1);
    assert!(hits[0][1] < 0.5 && hits[0][3] > 0.5);
}
