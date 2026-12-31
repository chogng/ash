use super::constrain;
use super::grid_cells;
use super::layout_frame;
use crate::scene::SceneError;

const FRAME: [f64; 18] = [
    120., 100., 1., 1., 500., 500., 0., 1., 5., 5., 5., 5., 10., 2., 0., 1., 0., 0.,
];

const CHILD: [f64; 11] = [50., 10., 10., 1., 500., 500., 1., 0., 0., 0., 0.];

#[test]
fn wrap_uses_minima_then_redistributes_capped_shares() {
    let mut first = CHILD;
    first[4] = 30.;
    let mut last = CHILD;
    last[2] = 80.;
    let rows = [first, CHILD, last].concat();
    let result = layout_frame::<SceneError>(&FRAME, &rows, &[], &mut |_, _| panic!()).unwrap();
    assert_eq!(
        result,
        [
            120., 32., 5., 5., 30., 10., 45., 5., 70., 10., 5., 17., 110., 10.
        ]
    );
}

#[test]
fn grid_remeasures_nested_content_before_hugging_rows() {
    // One fixed column, one fill, a spanning item and an implicit second row.
    let grid = [2., 1., 1., 1., 30., -1., 0., 1., 1., 2., 1., 2., 1., 1., 1.];
    assert_eq!(grid_cells(&grid).unwrap(), [2, 0, 0, 2, 1, 0, 1, 1, 1]);
    let mut nested = CHILD;
    nested[8] = 1.;
    let rows = [nested, CHILD].concat();
    let result = layout_frame::<SceneError>(&FRAME, &rows, &grid, &mut |index, [w, h]| {
        assert_eq!(index, 0);
        assert!(h.is_nan());
        assert_eq!(w, 110.);
        Ok([w, 24.])
    })
    .unwrap();
    assert_eq!(result, [120., 46., 5., 5., 110., 24., 5., 31., 30., 10.]);
    assert!(grid_cells(&grid[..grid.len() - 1]).is_err());
    assert!(layout_frame::<SceneError>(&FRAME, &CHILD, &grid, &mut |_, _| panic!()).is_err());
}

#[test]
fn free_children_use_the_final_parent_size_once() {
    let mut rows = [
        100., 50., 200., 10., 10., 20., 30., 20., 4., 3., 5., 5., 80., 10., 2., 1.,
    ];
    constrain(&mut rows).unwrap();
    assert_eq!(&rows[4..8], &[20., 20., 60., 0.001]);
    assert_eq!(&rows[10..14], &[105., -15., 80., 10.]);
    assert!(constrain(&mut rows[1..]).is_err());
}

#[test]
fn nested_tree_constrains_and_reorders_without_reapplying_offsets() {
    let mut nodes = [[0.; 24]; 3];
    for node in &mut nodes {
        node[2..4].copy_from_slice(&[100., 100.]);
        node[6..8].copy_from_slice(&[20., 20.]);
        node[10..12].fill(f64::INFINITY);
    }
    nodes[0][0] = 3.;
    nodes[0][1] = 1.;
    nodes[0][6] = 150.;
    nodes[0][7] = 100.;
    nodes[1][0] = 2.;
    nodes[1][1] = 64.;
    nodes[1][12] = 2.;
    nodes[2][0] = 3.;
    let result = super::layout_tree::<crate::scene::SceneError>(
        nodes.as_flattened(),
        &[],
        &mut |_, _, _, _| unreachable!(),
    )
    .unwrap();
    assert_eq!(&result[6..12], &[50., 0., 20., 20., 0., 1.]);
    assert_eq!(result[17], 0.);
    nodes[1][0] = 4.;
    assert!(
        super::layout_tree::<crate::scene::SceneError>(
            nodes.as_flattened(),
            &[],
            &mut |_, _, _, _| unreachable!()
        )
        .is_err()
    );
}
