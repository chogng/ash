use super::Frame;
use super::Pixmap;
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
    let mut out = Pixmap::new(40, 20).unwrap();
    for (time, x) in [(0., 2), (500., 22)] {
        scene.render(
            &mut out,
            &Frame {
                time,
                images: &HashMap::new(),
                videos: &HashMap::new(),
            },
            None,
        )?;
        assert_eq!(out.pixel(x, 4).unwrap().green(), 34);
        assert_eq!(out.pixel(16, 4).unwrap().green(), 255);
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
    let mut out = Pixmap::new(4, 4).unwrap();
    let mut source = Pixmap::new(8, 4).unwrap();
    for row in source.data_mut().chunks_exact_mut(32) {
        row[16..].fill(255);
    }
    let mut videos = HashMap::new();
    let images = HashMap::new();
    assert!(
        scene
            .render(
                &mut out,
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
    scene.render(
        &mut out,
        &Frame {
            time: 0.,
            images: &images,
            videos: &videos,
        },
        None,
    )?;
    assert_eq!(out.pixel(2, 2).unwrap().alpha(), 255);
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
    let mut output = Pixmap::new(64, 28).unwrap();
    scene.render(
        &mut output,
        &Frame {
            time: 0.,
            images: &HashMap::new(),
            videos: &HashMap::new(),
        },
        None,
    )?;
    assert_eq!(output.pixel(2, 4).unwrap().alpha(), 0);
    assert!((126..=129).contains(&output.pixel(25, 13).unwrap().red()));
    assert!((60..=68).contains(&output.pixel(39, 13).unwrap().blue()));
    Ok(())
}

#[test]
fn preserves_run_offsets_after_surrogate_pairs_and_escapes_markup() -> anyhow::Result<()> {
    let shape: super::Shape = serde_json::from_value(json!({
        "kind":"text","id":"title","x":0,"y":0,"width":200,"height":100,"rotation":0,
        "text":"🎥<A&>","textAutoResize":"width","fontSize":15,
        "textRuns":[{"start":3,"end":5,"style":{"fill":"#2244ff","fontWeight":700}}]
    }))?;
    let super::Kind::Text {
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
