use super::Frame;
use super::Pixmap;
use super::Renderer;
use super::Scene;
use serde_json::json;
use std::collections::HashMap;

#[test]
fn samples_poses_and_preserves_group_coordinates_and_clip() -> anyhow::Result<()> {
    let frame = serde_json::from_str(
        r##"{
        "kind":"frame","id":"scene","fill":"#ffffff","clip":true,
        "x":100,"y":50,"width":40,"height":20,"rotation":0,
        "children":[{"kind":"group","id":"g","x":0,"y":0,"width":40,"height":20,"rotation":0,"contentWidth":20,"contentHeight":10,
          "children":[{"kind":"rectangle","id":"r","fill":"#cc2200","x":0,"y":0,"width":5,"height":10,"rotation":0,
          "motion":{"duration":1000,"loop":false,"keyframes":[
            {"offset":0,"x":0,"y":0,"opacity":1,"rotation":0},
            {"offset":1,"x":20,"y":0,"opacity":1,"rotation":0}
          ]}}]}]
    }"##,
    )?;
    let scene = Scene::new(frame, 40., 20., None)?;
    let mut renderer = Renderer::new(scene, 40, 20)?;
    for (time, x) in [(0., 2), (500., 22)] {
        renderer.render(
            &Frame {
                time,
                images: &HashMap::new(),
                videos: &HashMap::new(),
            },
            None,
        )?;
        assert_eq!(renderer.target().pixel(x, 4).unwrap().green(), 34);
        assert_eq!(renderer.target().pixel(16, 4).unwrap().green(), 255);
    }
    Ok(())
}

#[test]
fn crop_uses_the_current_video_frame_and_never_opens_a_path() -> anyhow::Result<()> {
    let shape = serde_json::from_value(json!({
        "kind":"image","assetVersionId":"poster","id":"layer","x":0,"y":0,"rotation":0,"width":4,"height":4,
        "crop":{"x":0.5,"y":0,"width":0.5,"height":1}
    }))?;
    let scene = Scene::new(shape, 4., 4., None)?;
    let mut renderer = Renderer::new(scene, 4, 4)?;
    let mut source = Pixmap::new(8, 4).unwrap();
    for row in source.data_mut().chunks_exact_mut(32) {
        row[16..].fill(255);
    }
    let mut videos = HashMap::new();
    let images = HashMap::new();
    assert!(
        renderer
            .render(
                &Frame {
                    time: 0.,
                    images: &images,
                    videos: &videos
                },
                None
            )
            .is_err()
    );
    videos.insert("layer".into(), source);
    renderer.render(
        &Frame {
            time: 0.,
            images: &images,
            videos: &videos,
        },
        None,
    )?;
    assert_eq!(renderer.target().pixel(2, 2).unwrap().alpha(), 255);
    Ok(())
}

#[test]
fn translucent_artwork_keeps_canvas_position_and_shadow_alpha() -> anyhow::Result<()> {
    let frame = serde_json::from_value(json!({
        "kind":"frame","id":"parent","x":0,"y":0,"width":64,"height":28,"clip":true,"rotation":0,
        "children":[{"kind":"rectangle","id":"layer","x":20,"y":8,"width":10,"height":10,"rotation":0,
        "opacity":0.5,"fill":"#ff0000","effects":[{"type":"drop-shadow","blur":2,"x":14,"y":0,"color":"#0000ff80"}]}]
    }))?;
    let scene = Scene::new(frame, 64., 28., None)?;
    let mut renderer = Renderer::new(scene, 64, 28)?;
    renderer.render(
        &Frame {
            time: 0.,
            images: &HashMap::new(),
            videos: &HashMap::new(),
        },
        None,
    )?;
    assert_eq!(renderer.target().pixel(2, 4).unwrap().alpha(), 0);
    assert!((126..=129).contains(&renderer.target().pixel(25, 13).unwrap().red()));
    assert!((60..=68).contains(&renderer.target().pixel(39, 13).unwrap().blue()));
    Ok(())
}

#[test]
fn preserves_run_offsets_after_surrogate_pairs_and_escapes_markup() -> anyhow::Result<()> {
    let shape: super::Shape = serde_json::from_value(json!({
        "kind":"text","id":"title","x":0,"y":0,"width":200,"height":100,"rotation":0,
        "text":"🎥<A&>","textAutoResize":"width","fontSize":15,
        "textRuns":[{"start":3,"end":5,"style":{"fill":"#2244ff","fontWeight":700}}]
    }))?;
    let super::scene::Kind::Text {
        text,
        font_size,
        text_runs,
    } = &shape.kind
    else {
        unreachable!()
    };
    let body = super::text::render(
        &shape,
        text,
        *font_size,
        text_runs,
        &super::artwork::options(),
    )?;
    assert!(body.contains("🎥&lt;</tspan>"));
    assert!(body.contains("fill=\"#2244ff\">A&amp;</tspan>"));
    assert!(body.contains("&gt;</tspan>"));
    Ok(())
}

#[test]
fn fades_overlapping_children_once_and_restores_only_their_ink() -> anyhow::Result<()> {
    let shape = serde_json::from_str(
        r##"{
        "kind":"frame","id":"root","x":0,"y":0,"width":320,"height":180,"rotation":0,
        "clip":true,"fill":"#0000ff","children":[
            {"kind":"group","id":"row","x":0,"y":0,"width":320,"height":180,"rotation":0,
             "contentWidth":320,"contentHeight":180,
             "motion":{"duration":1000,"loop":false,"keyframes":[
                 {"offset":0,"x":0,"y":0,"rotation":0,"opacity":0.5},
                 {"offset":1,"x":30,"y":0,"rotation":0,"opacity":0.5}
             ]},
             "children":[
                 {"kind":"rectangle","id":"a","x":10,"y":30,"width":12,"height":10,"rotation":0,"fill":"#ff0000"},
                 {"kind":"rectangle","id":"b","x":16,"y":30,"width":12,"height":10,"rotation":0,"fill":"#ff0000"}
             ]}
        ]
    }"##,
    )?;
    let mut renderer = Renderer::new(Scene::new(shape, 320., 180., None)?, 320, 180)?;
    let media = HashMap::new();
    let mut frame = Frame {
        time: 0.,
        images: &media,
        videos: &media,
    };
    assert_eq!(renderer.render(&frame, None)?.unwrap().width(), 320);
    let first = renderer.target().clone();
    let overlap = first.pixel(18, 32).unwrap();
    assert_eq!(overlap, first.pixel(12, 32).unwrap());
    assert_eq!((overlap.red(), overlap.blue()), (128, 127));
    assert!(renderer.render(&frame, None)?.is_none());
    frame.time = 1000.;
    let damage = renderer.render(&frame, None)?.unwrap();
    assert!(damage.width() < 60 && damage.height() < 20);
    assert!(damage.left() <= 10 && damage.right() >= 58);
    assert_eq!(renderer.target().pixel(18, 32).unwrap().blue(), 255);
    assert_eq!(renderer.target().pixel(48, 32).unwrap(), overlap);
    frame.time = 0.;
    renderer.render(&frame, None)?;
    assert_eq!(first.data(), renderer.target().data());
    Ok(())
}

#[test]
fn clips_nested_rotated_artwork_and_preserves_overflow_outside_group_boxes() -> anyhow::Result<()> {
    let shape = serde_json::from_str(
        r##"{
        "kind":"frame","id":"root","x":0,"y":0,"width":80,"height":60,"rotation":0,
        "clip":true,"children":[
            {"kind":"frame","id":"mask","x":30,"y":20,"width":20,"height":20,"rotation":45,"clip":true,
             "children":[{"kind":"group","id":"overflow","width":2,"height":2,"contentWidth":2,"contentHeight":2,
              "x":0,"y":0,"rotation":0,"opacity":0.5,"children":[
                {"kind":"rectangle","id":"r","x":-20,"y":-20,"width":60,"height":60,"rotation":0,"fill":"#ff0000"}
             ]}]}
        ]
    }"##,
    )?;
    let mut renderer = Renderer::new(Scene::new(shape, 80., 60., None)?, 80, 60)?;
    let media = HashMap::new();
    let frame = Frame {
        time: 0.,
        images: &media,
        videos: &media,
    };
    renderer.render(&frame, None)?;
    assert_eq!(renderer.target().pixel(40, 30).unwrap().alpha(), 128);
    assert_eq!(renderer.target().pixel(31, 21).unwrap().alpha(), 0);
    assert_eq!(renderer.target().pixel(40, 18).unwrap().alpha(), 128);
    renderer.render(&frame, Some("#00ff00"))?;
    assert_eq!(renderer.target().pixel(31, 21).unwrap().green(), 255);
    Ok(())
}

#[test]
fn bundled_fonts_draw_latin_and_cjk_without_system_fonts() -> anyhow::Result<()> {
    for sample in ["Ash", "\u{57ce}\u{5e02}"] {
        let shape = serde_json::from_value(json!({
            "kind":"text","id":"t","text":sample,"fontFamily":"Arial","fontWeight":700,"fontSize":28,
            "x":0,"y":0,"width":120,"height":44,"rotation":0,"fill":"#ffffff"
        }))?;
        let mut renderer = Renderer::new(Scene::new(shape, 120., 44., None)?, 120, 44)?;
        let media = HashMap::new();
        renderer.render(
            &Frame {
                time: 0.,
                images: &media,
                videos: &media,
            },
            None,
        )?;
        assert!(
            renderer
                .target()
                .pixels()
                .iter()
                .filter(|p| p.alpha() > 50)
                .count()
                > 100
        );
    }
    Ok(())
}

#[test]
fn gradient_stops_preserve_transparency_and_stroke_opacity_is_applied_once() -> anyhow::Result<()> {
    let shape = serde_json::from_str(
        r##"{
        "kind":"frame","id":"frame","width":100,"height":30,"x":0,"y":0,"rotation":0,"clip":true,
        "fills":[{"type":"linear","handles":[{"x":0,"y":0},{"x":1,"y":0},{"x":0,"y":1}],
            "stops":[{"position":0,"color":"#ff000000"},{"position":1,"color":"#ff0000ff"}]}],
        "children":[{"kind":"path","id":"line","x":0,"y":0,"width":100,"height":30,"rotation":0,
            "opacity":0.5,"paths":[{"d":"M0 5 L100 25","fill":"none","stroke":"#0000ff","strokeWidth":4}]}]
    }"##,
    )?;
    let mut renderer = Renderer::new(Scene::new(shape, 100., 30., None)?, 100, 30)?;
    let media = HashMap::new();
    renderer.render(
        &Frame {
            time: 0.,
            images: &media,
            videos: &media,
        },
        None,
    )?;
    assert!(renderer.target().pixel(0, 20).unwrap().alpha() < 5);
    assert!(renderer.target().pixel(99, 5).unwrap().red() > 250);
    assert!((126..=129).contains(&renderer.target().pixel(50, 15).unwrap().blue()));
    Ok(())
}
