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
    assert_eq!(
        frame.resize([55., 30.], [-1., -1.], false).unwrap(),
        [49., 39., 1., 1.]
    );
    let rotated = super::Frame::from([10., 20., 40., 20., 90.]);
    let [x, y, width, height] = rotated.resize([-4., 20.], [1., 1.], true).unwrap();
    assert_eq!([width, height], [60., 30.]);
    let resized = super::Frame::from([x, y, width, height, 90.]);
    for offset in resized.local([40., 10.]) {
        assert!(offset.abs() < 1e-10);
    }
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
    assert_eq!(
        super::project_segment([-2., 0.], points[0], points[1]),
        [0., 2.]
    );
    assert_eq!(
        super::project_segment([11., 4.], points[0], points[1]),
        [1., 5.]
    );
    assert_eq!(super::winding(&points, [2., 2.]), 1);
    assert_eq!(super::winding(&points.repeat(2), [2., 2.]), 2);
    assert_eq!(super::winding(&points, [-1., 1.]), 0);
    assert_eq!(super::winding(&[], [2., 2.]), 0);
    let mut closed = points.to_vec();
    closed.push(points[0]);
    assert_eq!(super::winding(&closed, [2., 2.]), 1);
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

#[test]
fn selections_isolate_contours_and_marquee_in_world_space() {
    let mut selection = super::Selection::default();
    selection.set(vec!["b".into(), "a".into(), "b".into()]);
    assert_eq!(selection.ids(), ["b", "a"]);
    selection.select_node(2, 3, true);
    selection.select_node(2, 4, true);
    assert_eq!(selection.nodes(), [3, 4]);
    selection.select_node(3, 4, true);
    assert_eq!(selection.nodes(), [4]);
    selection.marquee(
        [0., 0., 100., 20., 90.].into(),
        &[[0., 0.5], [0.5, 0.5], [1., 0.5]],
        [45., 55., 10., 10.],
    );
    assert_eq!(selection.nodes(), [2]);
    selection.select_width("w".into(), false);
    selection.set(vec![]);
    assert_eq!(selection.nodes(), [0]);
    assert!(selection.widths().is_empty());
}

#[test]
fn camera_clamps_zoom_around_the_anchor_and_drag_axes_match_native_preview() {
    let mut camera = super::Camera::default();
    camera.fit([5., -10., 120., 60.], [300., 160.], [30., 20.], [0.1, 4.]);
    assert_eq!(camera.world([150., 80.]), [65., 20.]);
    let anchor = [37., 92.];
    let before = camera.world(anchor);
    camera.zoom(anchor, 10., [0.1, 4.]);
    assert_eq!(camera.scale, 4.);
    assert_eq!(camera.world(anchor), before);
    let mut parent = node("frame", 0, None);
    parent["frame"] = json!([5, 10, 100, 100, 37]);
    let mut scene = scene(&[parent, node("ellipse", 12, Some(0))]);
    scene.begin_drag("v", &[1]).unwrap();
    let row = scene.drag_transforms("v").unwrap();
    for d in [[2., 8.], [-0.25, 36.125]] {
        let sample = [0, 1]
            .map(|i| super::drag_coordinate(row[i], d, row[2], [row[3 + 2 * i], row[4 + 2 * i]]));
        assert_eq!(sample.as_slice(), scene.preview("v", d).unwrap());
    }
}

#[test]
fn width_stops_preserve_shape_after_inserting_a_sample_and_share_the_closed_seam() {
    use super::stroke;
    let stops = stroke::stops(&[[0., 0.5, 1.], [1., 2., -0.25]], false);
    let [value, slope] = stroke::width(&stops, 0.45);
    let next = stroke::stops(&[stops[0], [0.45, value, slope], stops[1]], false);
    for i in 0..=20 {
        let t = f64::from(i) / 20.;
        assert!((stroke::width(&stops, t)[0] - stroke::width(&next, t)[0]).abs() < 1e-10);
    }
    let closed = stroke::stops(&stops, true);
    assert_eq!(stroke::width(&closed, 0.), stroke::width(&closed, 1.));
}

#[test]
fn a_network_bridge_does_not_create_an_extra_face() {
    let vertices = [[0., 0.], [1., 0.], [1., 1.], [0., 1.], [2., 1.]];
    let rows = [(0, 1), (1, 2), (2, 3), (3, 0), (2, 4)].map(|(i, j)| {
        let [a, b] = vertices[i];
        let [c, d] = vertices[j];
        [i as f64, j as f64, a, b, a, b, c, d, c, d]
    });
    let regions = super::vector::Network::new(5, &rows).unwrap().regions();
    assert_eq!(regions.pick([0.5, 0.5]), Some(0));
    assert_eq!(regions.pick([1.5, 0.5]), None);
    assert_eq!(regions.fills(&[1]).unwrap(), [0]);
    assert!(regions.fills(&[]).is_err());
    let faces = regions.rows;
    assert_eq!(faces.len(), 9);
    assert_eq!(faces[2], -1.);
    assert_eq!(faces[1], 4.);
    assert!((faces[0] - 2.).abs() < 1e-10);
    assert!(super::vector::Network::new(4, &rows).is_err());
}

#[test]
fn fitting_a_cubic_includes_its_interior_extrema_and_respects_rotation() {
    let curve = [[0., 0., 0., 1., 1., 1., 1., 0.]];
    let frame = [0., 0., 100., 100., 90.].into();
    let [x, y, w, h, left, top] = super::contour::fit(frame, &curve);
    assert!((x - 12.5).abs() < 1e-9);
    assert!((y - 12.5).abs() < 1e-9);
    assert_eq!([w, h, left, top], [100., 75., 0., 0.]);
    assert!(super::contour::trim(&curve, [100., 100.], 300.).is_none());
}

#[test]
fn width_snap_prefers_existing_stops_to_midpoints_at_equal_distance() {
    use super::stroke;
    let line = [[0., 0., 0.], [100., 0., 100.]];
    let targets = stroke::snap_targets(&[&line], 0, &[[50., 0.]], &[]);
    assert_eq!(stroke::snap(&targets, 0.375, 100., 15.), 0.5);
    assert_eq!(stroke::snap(&targets, 0.375, 100., 10.), 0.375);
}

#[test]
fn intersection_remaps_reversed_overlaps_and_rejects_invalid_edge_indices() {
    let points = [[0., 0.], [1., 0.], [1.5, 0.], [0.5, 0.]];
    let rows = [
        [0., 1., 0., 0., 0., 0., 1., 0., 1., 0.],
        [2., 3., 1.5, 0., 1.5, 0., 0.5, 0., 0.5, 0.],
    ];
    let network = super::vector::Network::new(4, &rows).unwrap();
    let edit = network
        .intersect(&points, &[[0., 0.5, 1., 1.], [0., 1., 1., 0.5]])
        .unwrap();
    assert_eq!(edit.vertices.len(), 4);
    assert_eq!(edit.edges.len(), 3);
    assert_eq!(edit.replacements, [vec![0, 1], vec![2, 1]]);
    assert!(network.intersect(&points, &[[0., 0., 2., 0.]]).is_err());
    let edit = network.merge(&points, &[0, 3], Some(3)).unwrap().unwrap();
    assert_eq!(edit.vertices[0], (Some(3), points[3]));
    assert_eq!(edit.mapping, [0, 1, 2, 0]);
    assert_eq!(edit.edges[0].2[0], points[3]);
}

#[test]
fn anchor_gestures_keep_paint_order_and_move_only_incident_controls() {
    let points = [[0., 0.], [1., 0.], [0.5, 0.5]];
    assert_eq!(
        super::vector::nearest_anchor(&points, 2, [0.5, 0.], [20., 100.], 10.),
        Some(0)
    );
    assert_eq!(
        super::vector::nearest_anchor(&points, 2, [0.5, 0.], [20., 100.], 9.),
        None
    );
    let edges = [[0., 1., 0., 0., 0.25, 0., 0.75, 0., 1., 0.]];
    let network = super::vector::Network::new(3, &edges).unwrap();
    assert_eq!(
        network.translated(&points, &[1], [0., 1.]).unwrap(),
        vec![1., 0., 1., 1., 0., 2., 0.75, 1.]
    );
    let edit = network.split_edge(&points, 0, 0.5).unwrap();
    assert_eq!(edit.replacements, vec![vec![0, 1]]);
    assert_eq!(edit.vertices[3], (None, [0.5, 0.]));
}

#[test]
fn scroll_targets_distinguish_direct_children_and_exclude_hidden_subtrees() {
    let row = |parent, flags| [parent, 0., 0., 10., 10., 0., 10., 10., flags, 0., 0.];
    let rows = [
        row(-1., 18.),
        row(0., 16.),
        row(1., 0.),
        row(0., 82.),
        row(3., 0.),
        row(0., 17.),
        row(5., 0.),
    ];
    assert_eq!(
        super::ScrollTree::target_kinds(rows.as_flattened()).unwrap(),
        [0, 1, 2, 0, 0, 1, 1]
    );
    assert!(super::ScrollTree::target_kinds([row(-1., 18.), row(1., 0.)].as_flattened()).is_err());
}

#[test]
fn nested_viewports_consume_deltas_before_their_ancestors() {
    let rows = [
        [-1., 0., 0., 100., 100., 0., 100., 100., 18., 0., 0.],
        [0., 0., 80., 100., 100., 0., 100., 100., 18., 0., 0.],
        [1., 0., 150., 10., 10., 0., 10., 10., 0., 0., 0.],
        [0., 0., 500., 20., 20., 0., 20., 20., 4., 0., 0.],
    ];
    let mut tree = super::ScrollTree::new(rows.as_flattened()).unwrap();
    assert_eq!(tree.metrics(), [0., 80., 0., 0.]);
    assert_eq!(tree.scroll(2, [0., 70.], None), [1., 0., 60., 0., 0., 10.]);
    assert_eq!(tree.reveal(2), [1., 0., 60., 0., 0., 80.]);
    assert_eq!(
        tree.projection(),
        [0., 0., 0., 1., 0., 0., 2., 0., 90., 3., 0., 500.]
    );
    assert!(tree.reveal(3).is_empty());
    assert!(super::ScrollTree::new(&[0.; 11]).is_err());
}

#[test]
fn overlay_hit_uses_the_new_bounds_and_the_original_paint_slot() {
    let mut nodes = vec![node("rectangle", 0, None); super::BLOCK + 1];
    nodes.push(node("rectangle", 100, None));
    let mut editor = scene(&nodes);
    editor.translate(0, 100., 0.).unwrap();
    assert_eq!(editor.hit([111., 10.], true, true), Some(super::BLOCK + 1));
    editor.translate(0, 200., 0.).unwrap();
    assert_eq!(editor.hit([211., 10.], true, true), Some(0));
    assert_eq!(editor.hit([11., 10.], true, true), Some(super::BLOCK));
}

#[test]
fn open_strokes_and_variable_widths_do_not_inherit_the_clipped_width() {
    use super::stroke::{aligned_width, inset};
    assert_eq!(aligned_width(2., true, false), Some(4.));
    assert_eq!(aligned_width(0., true, false), Some(0.));
    assert_eq!(aligned_width(2., true, true), None);
    assert_eq!(aligned_width(2., false, false), None);
    assert_eq!(inset("circle-arrow", 2.), 1.);
    assert_eq!(inset("diamond-arrow", 2.), 2.);
}

#[test]
fn joining_paths_uses_design_pixels_and_retains_tie_order() {
    use super::contour::join;
    let points = [[0., 0.], [1., 1.], [0.1, 1.], [1., 0.2]];
    assert_eq!(join(points, [1., 100.]), [false, false, false]);
    assert_eq!(join(points, [100., 1.]), [false, true, false]);
    assert_eq!(join([[0., 0.]; 4], [1., 1.]), [false, false, true]);
}

#[test]
fn mirrored_tangents_preserve_length_and_span_the_seam() {
    use super::contour::Handles;
    use super::contour::handles;
    let points = [
        [0., 0., 0., 0.5, 0., 0., 0.],
        [0.75, 0., 0., 0., 0., 0., 0.],
        [0., 0.75, 0., 0., 0., 0., 0.],
    ];
    assert_eq!(
        handles(&points, &[0], false, [100., 25.], Handles::Angle),
        vec![0., -0.125, 0., 0.25, 0.]
    );
    assert_eq!(
        handles(&points, &[0], true, [100., 25.], Handles::Equal),
        vec![0., -0.125, 0.125, 0.125, -0.125]
    );
}

#[test]
fn network_handles_keep_branch_controls_and_cut_copies_the_source() {
    use super::contour::Handles;
    use super::vector::Network;
    let points = [[0., 0.], [0.75, 0.], [0., 0.75], [1., 1.]];
    let edges = [
        [1., 0., 0.75, 0., 0., 0., 0., 0., 0., 0.],
        [0., 2., 0., 0., 0., 0., 0., 0., 0., 0.75],
        [0., 3., 0., 0., 0., 0., 0., 0., 1., 1.],
    ];
    let pair = Network::new(4, &edges[..2]).unwrap();
    assert_eq!(
        pair.handles(&[0, 1], Handles::Equal),
        vec![0., 2., 0.125, -0.125, 1., 1., -0.125, 0.125]
    );
    let branch = Network::new(4, &edges).unwrap();
    assert!(branch.handles(&[0], Handles::Angle).is_empty());
    assert_eq!(branch.handles(&[0], Handles::Corner).len(), 12);
    let cut = branch.cut(&points, 0).unwrap();
    assert_eq!(&cut.vertices[4..], &[(Some(0), points[0]); 2]);
    assert_eq!(cut.edges[0].1, [1, 0]);
    assert_eq!(cut.edges[1].1, [4, 2]);
    assert_eq!(cut.edges[2].1, [5, 3]);
}
