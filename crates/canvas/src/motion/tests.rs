use super::cuts;
use super::position;
use super::restore;
use super::sample;
use super::split;

#[test]
fn a_retimed_cut_uses_the_same_source_clock_and_holds_the_final_frame() {
    let [left, duration, start, right] = split(1000., 100., 2000., 250.);
    let mut shots = [[0., 250., 100., left], [0., duration, start, right]];
    cuts(&mut shots).unwrap();
    assert_eq!(position(&shots, 250., 25.), Some([1., 0., 600.]));
    assert_eq!(position(&shots, 1000., 25.), Some([1., 1., 2020.]));
    assert_eq!(restore(0., 250., 1000., 250., 1., 25.), 210.);
    assert!(cuts(&mut [[0., 0., 0., 0.]]).is_err());
}

#[test]
fn keyframes_interpolate_locally_and_only_repeat_when_requested() {
    let keys = [[0., 0., 2., 0., 1.], [1., 10., 4., 90., 0.]];
    assert_eq!(
        sample(&keys, 150., 100., true).unwrap(),
        [0.5, 5., 3., 45., 0.5]
    );
    assert_eq!(sample(&keys, 150., 100., false).unwrap(), keys[1]);
    assert!(sample(&[], 0., 100., false).is_err());
}

#[test]
fn tracks_keep_layer_order_and_independent_clocks_between_frames() {
    let mut tracks = super::Tracks::default();
    let keys = [[0., 0., 2., 0., 1.], [1., 10., 4., 90., 0.]];
    tracks.add(&keys, 100., true).unwrap();
    tracks.add(&keys, 300., false).unwrap();
    assert!(tracks.looping());
    assert_eq!(tracks.duration(), 300.);
    assert_eq!(tracks.sample(150.).unwrap(), [[5., 3., 45., 0.5]; 2]);
    assert_eq!(
        tracks.sample(300.).unwrap(),
        [[0., 2., 0., 1.], [10., 4., 90., 0.]]
    );
    assert!(tracks.add(&[], 100., false).is_err());
}

#[test]
fn transition_pairs_respect_sibling_order_and_dissolve_changed_content() {
    use super::transition::{pairs, sample};
    let layer = |parent, name, content, x| [parent, name, content, x, 0., 1., 1., 0., 255., 1., 1.];
    let frame = layer(-1., 0., 0., 0.);
    let old = [
        frame,
        layer(0., 1., 0., 10.),
        layer(0., 1., 1., 20.),
        layer(0., 2., 1., 30.),
    ];
    let new = [frame, layer(0., 1., 0., 60.), layer(0., 1., 2., 70.)];
    let plan = pairs(&old, &new).unwrap();
    assert_eq!(plan.len(), 5);
    assert_eq!(sample(&plan[1], 0.5)[0], 35.);
    assert_eq!(&plan[2][..3], &[0., 2., -1.]);
    assert_eq!(&plan[3][..3], &[0., -1., 2.]);
    assert_eq!(&plan[4][..3], &[0., 3., -1.]);
    assert_eq!(sample(&plan[2], 1.1)[6], 0.);
    assert_eq!(sample(&plan[3], 1.1)[6], 1.);
    assert!(pairs(&old, &[frame, layer(1., 2., 1., 5.)]).is_err());
}
