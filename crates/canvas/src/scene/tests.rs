use serde_json::Value;
use serde_json::json;

use super::FrameTree;
use super::Scene;
use super::SceneError;

fn node(kind: &str, x: i32, parent: Option<usize>) -> Value {
    json!({"kind": kind, "parent": parent, "frame": [x, 0, 40, 40, 0]})
}

fn scene(nodes: &[Value]) -> Scene {
    Scene::open(&json!(nodes).to_string()).unwrap()
}

#[test]
fn fork_shares_the_index_until_a_valid_patch_and_has_its_own_gesture() {
    let mut original = scene(&[node("rectangle", 0, None)]);
    assert!(original.begin_drag("a", &[0]).unwrap());
    let mut pane = original.fork();
    assert!(!pane.end_drag("a"));
    assert_eq!(pane.viewport([60., 0.], [100., 40.]), Some(vec![]));
    assert!(pane.patch("[]x").is_err());
    assert!(std::sync::Arc::ptr_eq(&original.spatial, &pane.spatial));
    let edit = json!([[0, node("rectangle", 60, None)]]);
    pane.patch(&edit.to_string()).unwrap();
    assert!(!std::sync::Arc::ptr_eq(&original.spatial, &pane.spatial));
    assert_eq!(pane.hit([80., 20.], true, true), Some(0));
    assert_eq!(original.hit([80., 20.], true, true), None);
    assert!(original.end_drag("a"));
}

#[test]
fn visible_draws_follow_a_leaf_across_views_without_detaching_the_tree() {
    let mut frame = node("frame", 0, None);
    frame["frame"] = json!([0, 0, 100, 100, 90]);
    let mut base = scene(&[
        frame,
        node("rectangle", 0, Some(0)),
        node("ellipse", 120, Some(0)),
    ]);
    let mut preview = base.fork();
    let min = [70., 10.];
    let max = [90., 30.];
    let rows = preview.draw(min, max);
    assert_eq!(rows.len(), 22);
    assert_eq!(&rows[11..13], &[1., 80.]);
    assert!((rows[13] - 20.).abs() < 1e-10);
    assert_eq!(&rows[14..16], &[40., 40.]);
    assert!(rows[16].abs() < 1e-10);
    assert_eq!(rows[17], 1.);
    assert!(rows[18] <= 60. && rows[19] <= 0. && rows[20] >= 100. && rows[21] >= 40.);
    assert!(preview.begin_drag("v", &[1]).unwrap());
    preview.translate(1, 140., 0.).unwrap();
    assert_eq!(preview.draw(min, max).len(), 11);
    assert_eq!(preview.hit([80., 20.], true, false), Some(0));
    assert_eq!(preview.hit([80., 170.], true, false), Some(1));
    assert_eq!(preview.viewport([70., 150.], [90., 170.]), None);
    assert_eq!(base.hit([80., 20.], true, false), Some(1));
    assert!(preview.translate(1, f64::NAN, 0.).is_err());
    assert!(preview.translate(0, 0., 0.).is_err());
    assert_eq!(preview.hit([80., 170.], true, false), Some(1));
    assert_eq!(preview.fork().geometry(), preview.geometry());
    assert!(preview.end_drag("v"));
    preview.translate(1, 0., 0.).unwrap();
    assert_eq!(preview.draw(min, max), base.draw(min, max));
    assert!(std::sync::Arc::ptr_eq(&preview.spatial, &base.spatial));
    preview.translate(1, 140., 0.).unwrap();
    preview.translate(2, 0., 0.).unwrap();
    assert_eq!(preview.hit([80., 20.], true, false), Some(2));
    assert_eq!(preview.hit([80., 170.], true, false), Some(1));
    assert_eq!(base.hit([80., 20.], true, false), Some(1));
}

#[test]
fn picks_in_reverse_paint_order_and_respects_ancestor_policy() {
    let mut nodes = [
        node("rectangle", 0, None),
        node("frame", 0, None),
        node("ellipse", 20, Some(1)),
    ];
    let point = [35.0, 20.0];
    assert_eq!(scene(&nodes).hit(point, false, false), Some(2));
    assert_eq!(scene(&nodes).hit([21.0, 1.0], true, false), Some(1));
    nodes[1]["atomic"] = json!(true);
    assert_eq!(scene(&nodes).hit(point, false, false), Some(1));
    assert_eq!(scene(&nodes).hit(point, true, false), Some(2));
    nodes[1]["locked"] = json!(true);
    assert_eq!(scene(&nodes).hit(point, true, false), Some(1));
    assert_eq!(scene(&nodes).hit([50.0, 20.0], true, false), Some(2));
    nodes[1]["clip"] = json!(true);
    assert_eq!(scene(&nodes).hit([50.0, 20.0], true, false), None);
    nodes[1]["hidden"] = json!(true);
    assert_eq!(scene(&nodes).hit(point, true, false), Some(0));
}

#[test]
fn boolean_contours_and_overflowing_strokes_extend_the_index() {
    let mut group = node("group", 0, None);
    group["contentWidth"] = json!(20);
    group["regions"] = json!([{"fill": [[[0,0],[40,0],[0,40]]], "strokes": []}]);
    let mut path = node("path", 0, Some(0));
    path["regions"] = json!([{"fill": [], "strokes": [{
        "alignment": "center", "tolerance": 3,
        "contours": [{"closed": false, "points": [[0,0],[50,50]]}]
    }]}]);
    let view = scene(&[group, path]);
    assert_eq!(view.hit([30.0, 30.0], false, true), None);
    assert_eq!(view.hit([30.0, 30.0], false, false), Some(0));
    assert_eq!(view.hit([30.0, 30.0], true, true), Some(1));
    assert_eq!(view.hit([106.0, 100.0], true, true), Some(1));
    assert_eq!(view.hit([107.0, 100.0], true, true), None);
}

#[test]
fn sparse_updates_match_rebuilds_and_refresh_descendants_only_for_geometry() {
    let mut nodes = [
        node("frame", 0, None),
        node("rectangle", 10, Some(0)),
        node("frame", 200, None),
    ];
    let mut view = scene(&nodes);
    for i in 1..=60 {
        let slot = i % 2;
        nodes[slot]["frame"][0] = json!((i * 37) % 101);
        nodes[slot]["frame"][4] = json!((i * 19) % 360);
        let patch = json!([[slot, nodes[slot]]]);
        let delta = view.patch(&patch.to_string()).unwrap();
        assert_eq!(delta.len(), (2 - slot) * 7);
        let rebuilt = scene(&nodes);
        assert_eq!(view.geometry(), rebuilt.geometry());
        for x in (-10..250).step_by(3) {
            let point = [f64::from(x), 20.0];
            assert_eq!(
                view.hit(point, true, false),
                rebuilt.hit(point, true, false)
            );
        }
    }
    nodes[0]["locked"] = json!(true);
    assert_eq!(
        view.patch(&json!([[0, nodes[0]]]).to_string())
            .unwrap()
            .len(),
        7
    );
}

#[test]
fn invalid_parents_and_failed_patches_leave_no_partial_index_edits() {
    let invalid = [node("rectangle", 0, None), node("ellipse", 0, Some(0))];
    assert!(Scene::open(&json!(invalid).to_string()).is_err());
    let mut view = scene(&[node("rectangle", 0, None)]);
    let edits = json!([
        [0, node("rectangle", 100, None)],
        [7, node("frame", 0, None)]
    ]);
    assert_eq!(
        view.patch(&edits.to_string()),
        Err(SceneError::InvalidScene)
    );
    assert_eq!(view.hit([10.0, 10.0], false, false), Some(0));
    assert_eq!(view.hit([110.0, 10.0], false, false), None);
}

#[test]
fn drag_is_relative_to_press_and_expires_on_cancel_or_stale_release() {
    let mut group = node("group", 0, None);
    group["contentWidth"] = json!(20);
    group["frame"][4] = json!(90);
    let mut view = scene(&[group, node("rectangle", 10, Some(0))]);
    view.begin_drag("a", &[1]).unwrap();
    assert_eq!(view.preview("a", [8.0, 0.0]).unwrap(), vec![10.0, -4.0]);
    let patch = json!([[1, node("rectangle", 20, Some(0))]]);
    view.patch(&patch.to_string()).unwrap();
    assert_eq!(view.preview("a", [4.0, 0.0]).unwrap(), vec![10.0, -2.0]);
    assert!(!view.end_drag("b"));
    assert!(!view.end_drag("a"));
    view.begin_drag("b", &[1]).unwrap();
    view.cancel_drag();
    assert_eq!(view.preview("b", [0.0, 0.0]), Err(SceneError::StalePreview));
}

#[test]
fn detached_frames_match_the_index_after_a_scaled_ancestor_rotates() {
    let mut group = node("group", 10, None);
    group["contentWidth"] = json!(20);
    let mut view = scene(&[
        group.clone(),
        node("frame", 4, Some(0)),
        node("rectangle", 2, Some(1)),
    ]);
    group["frame"][4] = json!(73);
    view.patch(&json!([[0, group]]).to_string()).unwrap();
    let rows = [
        [-1., 10., 0., 40., 40., 73., 20.],
        [0., 4., 0., 40., 40., 0., 0.],
        [1., 2., 0., 40., 40., 0., 0.],
    ];
    assert_eq!(
        super::resolve_frames(rows.as_flattened()).unwrap(),
        view.geometry()
    );
    for bad in [
        &rows[0][..6],
        &rows[1][..],
        &[-1., 0., f64::NAN, 1., 1., 0., 0.],
    ] {
        assert_eq!(super::resolve_frames(bad), Err(SceneError::InvalidScene));
    }
}

#[test]
fn proportional_resize_pins_the_opposite_corner_and_bounds_cover_the_selection() {
    let frame = super::Frame::from([10., 20., 40., 20., 0.]);
    assert_eq!(
        frame.resize([-20., 0.], [-1., -1.], true).unwrap(),
        [-10., 10., 60., 30.]
    );
    let second = super::Frame::from([-10., 34., 12., 18., 0.]);
    assert_eq!(
        super::Frame::union([frame, second]).values(),
        [-10., 20., 60., 32., 0.]
    );
}

#[test]
fn segment_projection_and_polygon_winding_handle_collapsed_and_reversed_edges() {
    let mut points = [[0., 0.], [8., 0.], [8., 8.], [0., 8.]];
    assert_eq!(
        super::project_segment([3., 4.], points[0], points[0]),
        [0., 5.]
    );
    assert_eq!(
        super::project_segment([4., 3.], points[0], points[1]),
        [0.5, 3.]
    );
    assert_eq!(super::winding(&points, [2., 2.]), 1);
    points.reverse();
    assert_eq!(super::winding(&points, [2., 2.]), -1);
}

#[test]
fn drag_checks_every_ancestor_and_only_siblings_can_resize_together() {
    let mut nodes = [
        node("frame", 0, None),
        node("frame", 2, Some(0)),
        node("rectangle", 0, Some(1)),
        node("rectangle", 20, Some(0)),
    ];
    let mut view = scene(&nodes);
    assert!(view.begin_drag("v", &[2, 3]).unwrap());
    assert!(
        view.resize("v", [10., 10.], [1., 1.], true)
            .unwrap()
            .is_empty()
    );
    for key in ["locked", "hidden"] {
        nodes[0][key] = json!(true);
        view.patch(&json!([[0, nodes[0]]]).to_string()).unwrap();
        assert!(!view.begin_drag("v", &[2]).unwrap());
        assert_eq!(view.preview("v", [1., 1.]), Err(SceneError::StalePreview));
        nodes[0][key] = json!(false);
    }
}

#[test]
fn world_placement_is_reversible_with_rotation_and_parent_scale() {
    let parent = super::Frame::from([122., -48., 260., 330., 73.]);
    let local = super::Frame::from([15., 9., 40., 17., -42.]);
    let resolved = local.placed(parent, 2.5).relative_to(parent, 2.5);
    for (a, b) in resolved.values().into_iter().zip(local.values()) {
        assert!((a - b).abs() < 1e-10);
    }
}

#[test]
fn panes_share_resolved_geometry_and_keep_separate_picking_and_gestures() {
    let rows = [
        [-1., 0., 0., 40., 40., 90., 20.],
        [0., 2., 3., 10., 10., 0., 0.],
    ];
    let kinds = r#"["group","ellipse"]"#;
    assert!(FrameTree::new(rows.as_flattened(), r#"["group"]"#).is_err());
    assert!(FrameTree::new(rows.as_flattened(), r#"["frame","ellipse"]"#).is_err());
    let frames = FrameTree::new(rows.as_flattened(), kinds).unwrap();
    for bad in ["[[2,{}]]", "[[1,{}],[1,{}]]", "[[1,{}],[0,{}]]"] {
        assert!(Scene::from_frames(&frames, bad).is_err());
    }
    let mut a = Scene::from_frames(&frames, "[]").unwrap();
    let mut b = Scene::from_frames(&frames, r#"[[0,{"locked":true}]]"#).unwrap();
    assert_eq!(a.geometry(), frames.geometry());
    assert_eq!(b.geometry(), a.geometry());
    assert_eq!(a.hit([24., 14.], true, false), Some(1));
    assert_eq!(b.hit([24., 14.], true, false), Some(0));
    assert!(!b.begin_drag("v", &[1]).unwrap());
    assert!(a.begin_drag("v", &[1]).unwrap());
    let moved = a.preview("v", [8., 0.]).unwrap();
    assert!((moved[0] - 2.).abs() < 1e-12);
    assert_eq!(moved[1], -1.);
    assert_eq!(a.drag_transforms("other"), Err(SceneError::StalePreview));
    assert!(a.end_drag("v"));
    assert_eq!(a.drag_transforms("v"), Err(SceneError::StalePreview));
}

#[test]
fn control_polygons_enclose_overflow_and_invalid_ranges_cannot_replace_the_index() {
    let frames = FrameTree::new(&[-1., 0., 0., 40., 40., 0., 0.], r#"["path"]"#).unwrap();
    let range = json!({"start":0,"end":8});
    let regions = json!([{"fill":[],"strokes":[{"alignment":"center","tolerance":2.0,"contours":[{"closed":false,"points":range}]}]}]);
    let input = json!([[0,{"regions":regions}]]).to_string();
    let controls = [0., 0., 0., 120., 40., 120., 40., 0.];
    let mut scene = Scene::from_curves(&frames, &input, &controls).unwrap();
    for _ in 0..2 {
        assert_eq!(scene.hit([20., 90.], false, false), Some(0));
        assert_eq!(scene.hit([20., 120.], false, false), None);
    }
    let edit =
        json!([[0,{"kind":"path","frame":[50.,0.,40.,40.,0.],"regions":regions}]]).to_string();
    for bad in [&controls[..7], &[f64::NAN; 8], &[1.; 10]] {
        assert!(scene.patch_curves(&edit, bad).is_err());
        assert_eq!(scene.hit([20., 90.], false, false), Some(0));
    }
    scene.patch_curves(&edit, &controls).unwrap();
    assert_eq!(scene.hit([20., 90.], false, false), None);
    assert_eq!(scene.hit([70., 90.], false, false), Some(0));
    let resize = json!([[0,{"kind":"path","frame":[80.,0.,80.,40.,0.],"reuseRegions":true}]]);
    assert_eq!(
        scene.patch(&resize.to_string()),
        Err(SceneError::InvalidScene)
    );
    assert_eq!(scene.hit([70., 90.], false, false), Some(0));
    let moved = json!([[0,{"kind":"path","frame":[80.,0.,40.,40.,0.],"reuseRegions":true}]]);
    scene.patch(&moved.to_string()).unwrap();
    assert_eq!(scene.hit([100., 90.], false, false), Some(0));
    assert!(!scene.covered_by([0., 0.], [130., 70.]));
    assert!(scene.covered_by([-5., -100.], [130., 130.]));
}

#[test]
fn overlapping_out_of_order_patches_resolve_once_and_fail_atomically() {
    let mut nodes = [
        node("frame", 0, None),
        node("group", 10, Some(0)),
        node("rectangle", 20, Some(1)),
        node("ellipse", 30, Some(0)),
        node("rectangle", 40, None),
    ];
    nodes[1]["contentWidth"] = json!(40);
    let mut view = scene(&nodes);
    nodes[0]["frame"][4] = json!(90);
    nodes[1]["contentWidth"] = json!(80);
    nodes[2]["frame"][0] = json!(24);
    nodes[4]["frame"][0] = json!(60);
    let edits = json!([[4, nodes[4]], [2, nodes[2]], [0, nodes[0]], [1, nodes[1]]]);
    let result = view.patch(&edits.to_string()).unwrap();
    assert_eq!(result, scene(&nodes).geometry());
    let bad = json!([
        [4, nodes[4]],
        [0, nodes[0]],
        [4, node("rectangle", 0, None)]
    ]);
    assert_eq!(view.patch(&bad.to_string()), Err(SceneError::InvalidScene));
    assert_eq!(view.geometry(), result);
}

#[test]
fn viewport_preserves_order_ancestors_overflow_and_offscreen_hits() {
    let nodes = [
        node("rectangle", 300, None),
        node("frame", 200, None),
        node("rectangle", -200, Some(1)),
        node("rectangle", 0, None),
        node("text", 500, None),
    ];
    let mut board = scene(&nodes);
    assert_eq!(board.viewport([-10., -10.], [600., 60.]), None);
    assert_eq!(board.viewport([2., 2.], [8., 8.]), Some(vec![1, 2, 3, 4]));
    assert_eq!(board.hit([310., 10.], true, false), Some(0));
    board
        .patch(&json!([[1, node("frame", 400, None)]]).to_string())
        .unwrap();
    assert_eq!(board.viewport([2., 2.], [8., 8.]), Some(vec![3, 4]));
    assert_eq!(board.viewport([201., 1.], [210., 10.]), Some(vec![1, 2, 4]));
    assert_eq!(board.viewport([900., 900.], [990., 990.]), Some(vec![4]));
    assert_eq!(
        scene(&nodes[..1]).viewport([0., 0.], [1., 1.]),
        Some(vec![])
    );
}

#[test]
fn visible_rows_preserve_nested_scale_and_refresh_after_parent_edits() {
    let mut group = node("group", 60, Some(0));
    group["contentWidth"] = json!(20);
    group["frame"][4] = json!(90);
    let mut nodes = [
        node("frame", 10, None),
        group,
        node("path", 50, Some(1)),
        node("rectangle", 800, Some(1)),
    ];
    let mut pane = scene(&nodes);
    let before = pane.draw([40., 105.], [90., 160.]);
    assert_eq!(before.len(), 33);
    assert_eq!([before[0], before[11], before[22]], [0., 1., 2.]);
    assert_eq!(&before[23..27], &[70., 140., 40., 40.]);
    assert!(before[27].abs() < 1e-12);
    assert_eq!(before[28], 2.);
    nodes[0]["frame"][0] = json!(510);
    let patch = json!([[0, nodes[0]]]).to_string();
    pane.update_curves(&patch, &[], |_| {}).unwrap();
    assert!(pane.draw([40., 105.], [90., 160.]).is_empty());
    assert_eq!(
        pane.draw([540., 105.], [590., 160.]),
        scene(&nodes).draw([540., 105.], [590., 160.])
    );
}

#[test]
fn connector_bends_in_world_space_before_entering_a_scaled_group() {
    let from = [0., 0., 20., 10., 90.];
    let to = [100., 20., 20., 10., 0.];
    let points = super::connector_route(&from, &to, &[0., 0., 200., 100., 0., 2.]).unwrap();
    assert_eq!(points, [7.5, 2.5, 28.75, 2.5, 28.75, 12.5, 50., 12.5]);
}

#[test]
fn connector_hits_curved_sides_and_respects_the_label_below_a_symbol() {
    let mut shape = vec![0., 0., 100., 100., 0., 100., 100., 0., 0., 100., 80., 2.];
    shape.extend([0.5, 0., 0., 0., 1., 0., 0.5, 1., 1., 1., 0., 1.]);
    let below = [0., 200., 100., 100., 0.];
    let right = [200., 0., 100., 100., 0.];
    assert_eq!(
        super::connector_route(&shape, &below, &[]).unwrap(),
        [50., 100., 50., 200.]
    );
    let points = super::connector_route(&shape, &right, &[]).unwrap();
    assert!((85.0..87.5).contains(&points[0]));
    assert!(super::connector_route(&shape[..15], &right, &[]).is_err());
}

#[test]
fn updates_refresh_each_paint_block_and_shrink_the_combined_extent() {
    let mut nodes: Vec<_> = (0..71).map(|i| node("rectangle", 100 * i, None)).collect();
    let mut pane = scene(&nodes);
    let edits: Vec<_> = [0, 1, 15, 16, 17, 35, 70]
        .iter()
        .map(|&i| {
            nodes[i] = node("rectangle", 250, None);
            json!([i, nodes[i]])
        })
        .collect();
    pane.patch(&json!(edits).to_string()).unwrap();
    let mut rebuilt = scene(&nodes);
    assert!(pane.covered_by([150., -1.], [6950., 50.]));
    for x in [0., 250., 500., 1500., 1700., 3500., 7000.] {
        let min = [x, 0.];
        let max = [x + 40., 40.];
        assert_eq!(pane.viewport(min, max), rebuilt.viewport(min, max));
        assert_eq!(pane.hit(min, true, true), rebuilt.hit(min, true, true));
    }
    assert_eq!(pane.hit([260., 25.], true, true), Some(70));
}
