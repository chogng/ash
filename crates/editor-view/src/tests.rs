use super::GlyphFrame;
use super::MAX_GLYPHS;
use super::MAX_WRITES;

#[test]
fn snaps_after_layout_and_draws_only_painted_glyphs() {
    let mut frame = GlyphFrame::new();
    frame.begin();
    assert!(frame.row(-14.5, 20.0, &[1.9, 10., 4., 13., 1.]));
    assert!(frame.row(5.5, 20., &[]));
    assert!(frame.row(25.5, 20., &[90.5, 10., 4., 2., 3.]));
    assert_eq!(frame.finish(), 2);
    assert_eq!(frame.cells, [[1., -1., 13., 1.], [90., 39., 2., 3.]]);
    assert_eq!(frame.writes, [[0, 2]]);
}

#[test]
fn unchanged_prefix_shrinks_without_stale_instances_and_regrows() {
    let mut frame = GlyphFrame::new();
    let glyphs = [0., 10., 4., 1., 0., 8., 10., 4., 2., 0.];
    for (length, writes) in [(10, 1), (10, 0), (5, 0), (10, 1), (0, 0), (10, 1)] {
        frame.begin();
        assert!(frame.row(0., 20., &glyphs[..length]));
        assert_eq!(frame.finish(), length / 5);
        assert_eq!(frame.write_count(), writes);
    }
    frame.begin();
    assert!(frame.row(0., 20., &glyphs[..5]));
    assert!(frame.row(0., 20., &[8., 10., 4., 2., 1.]));
    assert_eq!(frame.finish(), 2);
    assert_eq!(frame.writes, [[1, 2]]);
}

#[test]
fn sparse_updates_reconstruct_the_frame_with_bounded_submissions() {
    let mut frame = GlyphFrame::new();
    let mut mirror = Vec::new();
    for revision in 0..16 {
        frame.begin();
        for i in 0..1024 {
            let glyph = if i % 11 == 0 { revision } else { 1 };
            assert!(frame.row(0., 16., &[f64::from(i), 8., 4., f64::from(glyph), 0.]));
        }
        mirror.resize(frame.finish(), [0.; 4]);
        assert!(frame.write_count() <= MAX_WRITES);
        for i in 0..frame.write_count() {
            let range = frame.start(i)..frame.end(i);
            mirror[range.clone()].copy_from_slice(&frame.cells[range]);
        }
        assert_eq!(mirror, frame.cells);
    }
}

#[test]
fn rejects_partial_records_and_oversized_frames() {
    let mut frame = GlyphFrame::new();
    assert!(!frame.row(0., 10., &[1.]));
    assert!(!frame.row(f64::NAN, 10., &[]));
    frame.cursor = MAX_GLYPHS;
    assert!(!frame.row(0., 10., &[0.; 5]));
}

#[test]
fn shifted_rows_cannot_retain_an_unrelated_glyph() {
    let mut frame = GlyphFrame::new();
    frame.begin();
    assert!(frame.row(0., 16., &[0., 8., 4., 1., 0., 8., 8., 4., 2., 0.]));
    assert_eq!(frame.finish(), 2);
    frame.begin();
    assert!(!frame.retain(1, 1));
    assert!(!frame.retain(0, 3));
    assert!(frame.retain(0, 2));
    assert_eq!(frame.finish(), 2);
    assert_eq!(frame.write_count(), 0);
}

#[test]
fn visible_offsets_and_tabs_follow_utf16_grapheme_boundaries() {
    let mut frame = GlyphFrame::new();
    assert_eq!(
        frame.layout(" a\t b", 1.5, 2.5, 4, &[]),
        [1.5, 4., 6.5, 11.5, 14., 16.5, 1., 4.]
    );
    assert_eq!(
        frame.layout("😀\tx", 0., 8., 4, &[12., f64::NAN, 8., 6.]),
        [0., 0., 12., 28., 34., 0., 3.]
    );
    assert_eq!(frame.layout("", 5., 8., 4, &[]), [5.]);
}
