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
    for row in source.data_mut().as_chunks_mut::<32>().0 {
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

fn raster(children: serde_json::Value) -> anyhow::Result<Pixmap> {
    let root = serde_json::from_value(json!({
        "kind":"frame","id":"root","width":100,"height":100,"x":0,"y":0,"rotation":0,
        "clip":true,"children":children
    }))?;
    let mut renderer = Renderer::new(Scene::new(root, 100., 100., None)?, 100, 100)?;
    let media = HashMap::new();
    renderer.render(
        &Frame {
            time: 0.,
            images: &media,
            videos: &media,
        },
        None,
    )?;
    Ok(renderer.target().clone())
}

fn rectangle(fill: &str) -> serde_json::Value {
    json!({"kind":"rectangle","id":"box","x":20,"y":20,"width":60,"height":60,"rotation":0,"fill":fill})
}

#[test]
fn gradients_follow_the_same_axes_as_canvas_paint() -> anyhow::Result<()> {
    let mut shape = rectangle("#ffffff");
    // Pixel center (59.5,62.5) maps to (0.3,0.4) along the authored axes.
    for (kind, expected) in [
        ("linear", 0.3),
        ("radial", 0.5),
        ("diamond", 0.7),
        ("angular", 0.4_f64.atan2(0.3) / std::f64::consts::TAU),
    ] {
        shape["fills"] = json!([{"type":kind,
            "handles":[{"x":0.50833333333,"y":0.50833333333},{"x":1.00833333333,"y":0.50833333333},{"x":0.50833333333,"y":1.00833333333}],
            "stops":[{"position":0,"color":"#ff0000"},{"position":1,"color":"#0000ff"}]}]);
        let pixel = raster(json!([shape]))?.pixel(59, 62).unwrap();
        assert!(
            pixel.blue().abs_diff((255. * expected).round() as u8) <= 1,
            "{kind} {pixel:?}"
        );
    }
    Ok(())
}

#[test]
fn transparent_fill_casts_an_outer_shadow_with_a_cutout_and_an_inner_shadow() -> anyhow::Result<()>
{
    let mut shape = rectangle("#ffffff00");
    shape["effects"] = json!([
        {"type":"inner-shadow","x":6,"y":0,"color":"#00ff00","blur":0},
        {"type":"drop-shadow","x":5,"y":0,"color":"#ff0000","spread":2,"blur":0}
    ]);
    let image = raster(json!([shape]))?;
    assert_eq!(image.pixel(21, 40).unwrap().green(), 255);
    assert_eq!(image.pixel(64, 40).unwrap().alpha(), 0);
    assert_eq!(image.pixel(86, 40).unwrap().red(), 255);
    assert_eq!(image.pixel(87, 40).unwrap().alpha(), 0);
    shape["effects"][1]["showBehind"] = json!(true);
    assert_eq!(raster(json!([shape]))?.pixel(64, 40).unwrap().red(), 255);
    Ok(())
}

#[test]
fn group_effects_use_combined_ink_and_preserve_the_outer_halo() -> anyhow::Result<()> {
    let mut second = rectangle("#0000ff");
    second["x"] = json!(26);
    let image = raster(json!([{"kind":"group","id":"g","x":0,"y":0,"rotation":0,
        "width":100,"height":100,"contentWidth":100,"contentHeight":100,
        "effects":[{"type":"drop-shadow","x":0,"y":8,"color":"#00ff00","blur":0},
            {"type":"inner-shadow","x":4,"y":0,"color":"#ff0000","blur":0}],
        "children":[rectangle("#0000ff"),second]}]))?;
    assert_eq!(image.pixel(21, 40).unwrap().red(), 255);
    assert_eq!(image.pixel(27, 40).unwrap().blue(), 255);
    assert_eq!(image.pixel(50, 86).unwrap().green(), 255);
    Ok(())
}

#[test]
fn progressive_backdrop_only_blurs_behind_the_shape() -> anyhow::Result<()> {
    let mut bg = rectangle("#ffffff");
    bg["x"] = json!(50);
    bg["height"] = json!(100);
    bg["y"] = json!(0);
    let mut glass = rectangle("#ffffff00");
    glass["effects"] = json!([{"type":"background-blur","blur":12,
        "progressive":{"startBlur":0,"start":{"x":0,"y":0},"end":{"x":0,"y":1}}}]);
    let image = raster(json!([bg, glass]))?;
    assert_eq!(image.pixel(49, 90).unwrap().alpha(), 0);
    assert!(image.pixel(49, 20).unwrap().alpha() < 15);
    assert!((85..=135).contains(&image.pixel(49, 75).unwrap().alpha()));
    Ok(())
}

#[test]
fn rotated_gradient_uses_layer_space_and_never_bleeds_a_transparent_stop() -> anyhow::Result<()> {
    let mut layer = rectangle("#ffffff");
    layer["rotation"] = json!(90);
    layer["fills"] = json!([{"type":"linear","handles":[{"x":0,"y":0},{"x":1,"y":0},{"x":0,"y":1}],
        "stops":[{"position":0,"color":"#ff000000"},{"position":0.5,"color":"#0000ff"},
                 {"position":0.5,"color":"#00ff00"},{"position":1,"color":"#00ff00"}]}]);
    let image = raster(json!([layer]))?;
    let blue = image.pixel(30, 35).unwrap();
    assert_eq!(blue.red(), 0);
    assert_eq!(blue.alpha(), blue.blue());
    assert!((130..=133).contains(&blue.blue()));
    assert_eq!(image.pixel(30, 50).unwrap().green(), 255);
    layer["fills"][0]["handles"][2] = json!({"x":1,"y":0});
    assert!(raster(json!([layer])).is_err());
    Ok(())
}

#[test]
fn fills_blend_in_stack_order_and_stroke_only_paths_survive_empty_fills() -> anyhow::Result<()> {
    let mut shape = rectangle("#ffffff");
    shape["fills"] = json!([{"type":"solid","color":"#000000","visible":false},
        {"type":"solid","color":"#ccaaff","blendMode":"plus-darker"},
        {"type":"solid","color":"#88ffbb"}]);
    let image = raster(json!([shape]))?;
    let c = image.pixel(50, 50).unwrap();
    assert_eq!((c.red(), c.green(), c.blue()), (0x55, 0xaa, 0xbb));
    let mut path = json!({"kind":"path","id":"path","width":60,"height":60,"x":20,"y":20,"rotation":0,
        "fills":[],"paths":[{"d":"M0 0H60V60H0Z","fill":"none","stroke":"#ff0000","strokeWidth":8,"alignment":"outside"}]});
    let image = raster(json!([path]))?;
    assert_eq!(image.pixel(18, 30).unwrap().red(), 255);
    assert_eq!(image.pixel(22, 30).unwrap().alpha(), 0);
    path["paths"][0]["alignment"] = json!("inside");
    let image = raster(json!([path]))?;
    assert_eq!(image.pixel(18, 30).unwrap().alpha(), 0);
    assert_eq!(image.pixel(22, 30).unwrap().red(), 255);
    Ok(())
}

#[test]
fn cropped_images_cast_shadows_and_blur_after_clipping() -> anyhow::Result<()> {
    let shape = serde_json::from_value(
        json!({"kind":"frame","id":"scene","x":0,"y":0,"rotation":0,"width":60,"height":40,
        "clip":true,"children":[{"kind":"image","id":"photo","assetVersionId":"a","crop":{"x":0,"y":0,"width":0.5,"height":1},
        "x":8,"y":8,"width":20,"height":20,"rotation":0,
        "effects":[{"type":"drop-shadow","x":13,"y":0,"blur":0,"color":"#ff0000"},
        {"type":"layer-blur","blur":4}]}]}),
    )?;
    let mut renderer = Renderer::new(Scene::new(shape, 60., 40., None)?, 60, 40)?;
    let mut image = Pixmap::new(40, 20).unwrap();
    image.fill(resvg::tiny_skia::Color::WHITE);
    let images = HashMap::from([("a".to_owned(), image)]);
    renderer.render(
        &Frame {
            time: 0.,
            images: &images,
            videos: &HashMap::new(),
        },
        None,
    )?;
    let pixels = renderer.target();
    assert_eq!(pixels.pixel(15, 16).unwrap().green(), 255);
    assert!(pixels.pixel(34, 16).unwrap().red() > 250);
    assert!(pixels.pixel(34, 16).unwrap().green() < 4);
    assert!((25..=120).contains(&pixels.pixel(41, 16).unwrap().red()));
    Ok(())
}

#[test]
fn background_blur_in_clipped_frame_samples_unfiltered_siblings() -> anyhow::Result<()> {
    let mut base = rectangle("#ffffff");
    base["width"] = json!(100);
    base["x"] = json!(0);
    let mut stripe = rectangle("#000000");
    stripe["x"] = json!(50);
    let mut glass = rectangle("#ffffff00");
    glass["effects"] = json!([{"type":"background-blur","blur":6}]);
    let mut wide = glass.clone();
    wide["effects"][0]["blur"] = json!(18);
    let expected = raster(json!([base, stripe, glass]))?;
    let clipped = json!({"kind":"frame","id":"clip","width":100,"height":100,"x":0,"y":0,"rotation":0,
        "clip":true,"children":[glass]});
    let stacked = raster(json!([base, stripe, wide, clipped]))?;
    let sample = expected.pixel(47, 50).unwrap();
    assert!((150..=230).contains(&sample.red()));
    assert_eq!(stacked.pixel(47, 50).unwrap(), sample);
    Ok(())
}

#[test]
fn moving_shadow_from_outside_the_viewport_repaints_and_clears_its_halo() -> anyhow::Result<()> {
    let shape = serde_json::from_value(
        json!({"kind":"frame","id":"scene","x":0,"y":0,"rotation":0,"width":80,"height":40,"clip":true,
        "children":[{"kind":"rectangle","id":"box","fill":"#ffffff","width":10,"height":10,"x":-12,"y":10,"rotation":0,
            "effects":[{"type":"drop-shadow","color":"#ff0000","x":18,"y":0,"blur":2}],
            "motion":{"duration":100,"loop":false,"keyframes":[
              {"offset":0,"x":-12,"y":10,"rotation":0,"opacity":1},
              {"offset":1,"x":20,"y":10,"rotation":0,"opacity":1}]}}]}),
    )?;
    let mut renderer = Renderer::new(Scene::new(shape, 80., 40., None)?, 80, 40)?;
    let media = HashMap::new();
    let mut frame = Frame {
        time: 0.,
        images: &media,
        videos: &media,
    };
    renderer.render(&frame, None)?;
    let first = renderer.target().clone();
    assert_eq!(first.pixel(10, 15).unwrap().red(), 255);
    frame.time = 100.;
    let area = renderer.render(&frame, None)?.unwrap();
    assert!(area.left() <= 6 && area.right() >= 48);
    assert_eq!(renderer.target().pixel(10, 15).unwrap().alpha(), 0);
    assert_eq!(renderer.target().pixel(42, 15).unwrap().red(), 255);
    frame.time = 0.;
    renderer.render(&frame, None)?;
    assert_eq!(renderer.target().data(), first.data());
    Ok(())
}

#[test]
fn paragraphs_use_run_metrics_list_counters_indent_and_grapheme_truncation() -> anyhow::Result<()> {
    let shape: super::Shape = serde_json::from_value(
        json!({"kind":"text","id":"title","text":"first\nsecond\nthird\nmore",
        "width":160,"height":92,"x":0,"y":0,"rotation":0,"fontSize":15,"textCase":"title","listType":"number",
        "paragraphIndent":9,"textTruncate":true,"maxLines":3,
        "textRuns":[{"start":6,"end":12,"style":{"listType":"bullet","fontSize":21,"lineHeight":38,"paragraphIndent":18}}]}),
    )?;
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
    assert!(body.contains("1. First"));
    assert!(body.contains("• Second"));
    assert!(body.contains("1. Third…"));
    assert!(body.contains(r#"x="18""#));
    assert!(!body.contains("More"));
    let mut label = json!({"kind":"text","id":"t","text":"ASH","fill":"#ffffff","width":100,"height":100,
        "x":0,"y":0,"fontSize":20,"rotation":0,"textVerticalAlign":"bottom","paragraphIndent":12});
    // Ash Sans has a 1,000-unit ascender and a 250-unit descender per em.
    let layout = super::text::measure_text(&serde_json::from_value(label.clone())?)?;
    assert_eq!(layout.height, 25.);
    let bottom = raster(json!([label]))?;
    label["textVerticalAlign"] = json!("top");
    let top = raster(json!([label]))?;
    assert_eq!(top.pixel(0, 10).unwrap().alpha(), 0);
    assert!(top.pixels().iter().any(|p| p.alpha() > 0));
    let line_bytes = layout.height as usize * top.width() as usize * 4;
    assert_eq!(
        &top.data()[..line_bytes],
        &bottom.data()[bottom.data().len() - line_bytes..]
    );
    Ok(())
}

#[test]
fn bundled_sans_synthesizes_small_caps_and_slants_only_the_italic_run() -> anyhow::Result<()> {
    let mut label = json!({"kind":"text","id":"t","text":"AH ash","fill":"#ffffff","fontFamily":"Ash Sans",
        "width":100,"height":60,"x":0,"y":0,"fontSize":22,"rotation":0});
    let plain = raster(json!([label]))?;
    label["textCase"] = json!("small-caps");
    let caps = raster(json!([label]))?;
    label["textCase"] = json!("original");
    label["textRuns"] = json!([{"start":3,"end":6,"style":{"fontStyle":"italic"}}]);
    let mixed = raster(json!([label]))?;
    for result in [caps, mixed] {
        assert_ne!(plain.data(), result.data());
        for (a, b) in plain
            .data()
            .as_chunks::<400>()
            .0
            .iter()
            .zip(result.data().as_chunks::<400>().0)
        {
            assert_eq!(&a[..32 * 4], &b[..32 * 4]);
        }
    }
    Ok(())
}

#[test]
fn retained_placement_matches_nested_edits_and_rejects_invalid_slots() -> anyhow::Result<()> {
    let mut direct = super::Editor::default();
    let mut reference = super::Editor::default();
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let patch = |edits| {
        serde_json::from_value(json!({
            "view":{"x":-10,"y":-10,"pixels":1.5,"width":300,"height":240}, "edits":edits
        }))
    };
    let shape = |id, x| json!({"id":id,"kind":"rectangle","x":x,"y":14,"width":12,"height":10,"rotation":0,"fill":"#aa0033"});
    let initial = json!([
        {"shape":shape("back", 5)},
        {"shape":{"id":"page","kind":"frame","x":12,"y":9,"width":140,"height":110,
            "rotation":17,"clip":true,"fill":"#eeeeee","children":[]},
        "children":[{"shape":shape("left", 4)},{"shape":shape("target", 20)},{"shape":shape("right", 60)}]}
    ]);
    assert!(direct.place(&[0], [0.; 3], &frame).is_err());
    direct.update(patch(initial.clone())?, &frame)?;
    reference.update(patch(initial)?, &frame)?;
    for path in [&[][..], &[2], &[1, 3], &[0, 0]] {
        assert!(direct.place(path, [0.; 3], &frame).is_err());
    }
    assert!(direct.place(&[0], [f32::NAN; 3], &frame).is_err());
    for pose in [[39., 21., 42.], [60., 14., 0.], [20., 14., 0.]] {
        let edit = patch(json!([{"from":0},{"from":1,"children":[
            {"from":0},{"from":1,"placement":pose},{"from":2}
        ]}]))?;
        let (expected_area, expected) = reference.update(edit, &frame)?.unwrap();
        let (area, tile) = direct.place(&[1, 1], pose, &frame)?.unwrap();
        assert_eq!(area, expected_area);
        assert_eq!(tile.data(), expected.data());
    }
    Ok(())
}

#[test]
fn editor_repaints_vacated_ink_inside_a_retained_slide() -> anyhow::Result<()> {
    let mut editor = super::Editor::default();
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let view = json!({"x":-10,"y":-10,"pixels":2,"width":240,"height":160});
    let slide = json!({"id":"slide","kind":"frame","x":-10,"y":-10,"width":100,
        "height":80,"rotation":0,"fill":"#123456","clip":false,"children":[]});
    let marker = |x| {
        json!({"id":"marker","kind":"rectangle","x":x,"y":10,"width":10,
        "height":10,"rotation":0,"fill":"#ff0000","opacity":0.5})
    };
    let patch = |edits| serde_json::from_value(json!({"view":view, "edits":edits}));
    let initial = patch(json!([{"shape":slide,"children":[{"shape":marker(5)}]}]))?;
    let (area, first) = editor.update(initial, &frame)?.unwrap();
    assert_eq!(area.width(), 240);
    let mixed = first.pixel(12, 24).unwrap();
    assert!(mixed.red() > 120);
    let background = first.pixel(70, 24).unwrap();
    assert_eq!(background.red(), 0x12);

    let moved = patch(json!([{"from":0,"children":[{"from":0,"placement":[15,10,0]}]}]))?;
    let (area, tile) = editor.update(moved, &frame)?.unwrap();
    assert_eq!(
        (area.x(), area.y(), area.width(), area.height()),
        (9, 19, 42, 22)
    );
    assert_eq!(tile.pixel(3, 5), Some(background));
    assert_eq!(tile.pixel(23, 5), Some(mixed));

    assert!(
        editor
            .update(patch(json!([{"from":0}]))?, &frame)?
            .is_none()
    );
    let removed = patch(json!([{"from":0,"children":[]}]))?;
    let (area, tile) = editor.update(removed, &frame)?.unwrap();
    assert_eq!(area.width(), 22);
    assert_eq!(tile.pixel(3, 5), Some(background));
    let cleared = patch(json!([]))?;
    let (_, tile) = editor.update(cleared, &frame)?.unwrap();
    assert!(tile.data().iter().all(|&v| v == 0));
    Ok(())
}

#[test]
fn editor_reorders_layers_and_resamples_the_camera_without_recompiling() -> anyhow::Result<()> {
    let mut editor = super::Editor::default();
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let rect = |id: &str, fill: &str| {
        json!({"id":id,"kind":"rectangle","x":4,"y":4,
        "width":10,"height":10,"rotation":0,"fill":fill})
    };
    let patch = |x, edits| {
        serde_json::from_value(json!({
            "view":{"x":x,"y":0,"pixels":1,"width":100,"height":60}, "edits":edits
        }))
    };
    let initial = patch(
        0,
        json!([{"shape":rect("red","#ff0000")},{"shape":rect("blue","#0000ff")}]),
    )?;
    let (_, tile) = editor.update(initial, &frame)?.unwrap();
    assert_eq!(tile.pixel(6, 6).unwrap().blue(), 255);
    let reorder = patch(0, json!([{"from":1},{"from":0}]))?;
    let (area, tile) = editor.update(reorder, &frame)?.unwrap();
    assert_eq!(area.width(), 12);
    assert_eq!(tile.pixel(3, 3).unwrap().red(), 255);
    let pan = patch(-30, json!([{"from":0,"count":2}]))?;
    let (area, tile) = editor.update(pan, &frame)?.unwrap();
    assert_eq!(area.width(), 100);
    assert_eq!(tile.pixel(6, 6).unwrap().alpha(), 0);
    assert_eq!(tile.pixel(36, 6).unwrap().red(), 255);
    assert!(
        editor
            .update(patch(0, json!([{"from":1},{"from":1}]))?, &frame)
            .is_err()
    );
    Ok(())
}

#[test]
fn pass_through_fills_sample_the_canvas_but_isolated_layers_do_not() -> anyhow::Result<()> {
    let bottom = rectangle("#808080");
    let mut top = rectangle("#ffffff");
    top["id"] = json!("top");
    top["x"] = json!(32);
    for (mode, expected) in [("multiply", 96), ("plus-darker", 65)] {
        top["fills"] = json!([{"type":"solid","color":"#c0c0c0","blendMode":mode}]);
        top["blendMode"] = json!("pass-through");
        let mixed = raster(json!([bottom, top]))?;
        assert_eq!(mixed.pixel(50, 50).unwrap().red(), expected);
        assert_eq!(mixed.pixel(25, 50).unwrap().red(), 128);
        assert_eq!(mixed.pixel(85, 50).unwrap().red(), 192);
        top["blendMode"] = json!("normal");
        let normal = raster(json!([bottom, top]))?;
        assert_eq!(normal.pixel(50, 50).unwrap().red(), 192);
    }
    Ok(())
}

#[test]
fn blur_preserves_svg_edge_widths_at_standard_and_double_density() {
    for (density, expected) in [(1, 68), (2, 65)] {
        let source = image::RgbaImage::from_fn(120 * density, 120 * density, |x, _| {
            image::Rgba([if x < 60 * density { 0 } else { 255 }, 0, 0, 255])
        });
        let result = super::blur::filter(&source, 12. * density as f32);
        let center = result.get_pixel(52 * density, 60 * density);
        assert!(
            center[0].abs_diff(expected) <= 1,
            "edge at {density}x: {center:?}"
        );
        assert_eq!(center[3], 255);
    }
}

#[test]
fn editor_matches_still_blending_and_repaints_when_only_the_background_changes()
-> anyhow::Result<()> {
    let mut editor = super::Editor::default();
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let layer = json!({"id":"r","kind":"rectangle","x":4,"y":4,"width":10,"height":10,
        "rotation":0,"fill":"#ff0000","blendMode":"multiply"});
    for (index, background) in ["#0000ff", "#ffffff", "#0000ff80"].into_iter().enumerate() {
        let edit = if index == 0 {
            json!({"shape":layer})
        } else {
            json!({"from":0})
        };
        let update = serde_json::from_value(json!({
            "view":{"x":0,"y":0,"pixels":1,"width":20,"height":20,"background":background},
            "edits":[edit]
        }))?;
        let (_, tile) = editor.update(update, &frame)?.unwrap();
        let scene = Scene::new(
            serde_json::from_value(json!({
                "id":"root","kind":"group","x":0,"y":0,"rotation":0,"width":20,"height":20,
                "contentWidth":20,"contentHeight":20,"children":[layer]
            }))?,
            20.,
            20.,
            None,
        )?;
        let mut still = Renderer::new(scene, 20, 20)?;
        still.render(&frame, Some(background))?;
        assert_eq!(tile.data(), still.target().data());
    }
    Ok(())
}

#[test]
fn backdrop_damage_is_local_and_matches_a_full_repaint() -> anyhow::Result<()> {
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let patch = |edits| {
        serde_json::from_value(json!({
            "view":{"x":0,"y":0,"pixels":1,"width":300,"height":150,"background":"#ffffff"}, "edits":edits
        }))
    };
    let full = |x| {
        patch(json!([
            {"shape":{"id":"m","kind":"rectangle","x":x,"y":45,"width":12,"height":12,"rotation":0,"fill":"#cc0044"}},
            {"shape":{"id":"f","kind":"frame","x":0,"y":0,"width":280,"height":150,"clip":true,"rotation":0,"fill":"#00000000","children":[]},
            "children":[{"shape":{"id":"glass","kind":"rectangle","x":160,"y":34,"width":40,"height":44,"rotation":0,
            "fill":"#00000000","effects":[{"type":"background-blur","blur":6}]}}]}
        ]))
    };
    for x in [20, 148, 165, 198] {
        let mut editor = super::Editor::default();
        let (_, initial) = editor.update(full(x)?, &frame)?.unwrap();
        let mut result = initial.clone();
        let patch = patch(json!([{"from":0,"placement":[x+1,45,0]},{"from":1}]))?;
        let (area, tile) = editor.update(patch, &frame)?.unwrap();
        if x == 20 {
            assert_eq!((area.width(), area.height()), (15, 14));
        }
        assert!(area.width() < 100);
        for row in 0..area.height() as usize {
            let start = (row + area.y() as usize) * 300 + area.x() as usize;
            let width = area.width() as usize;
            result.pixels_mut()[start..start + width]
                .copy_from_slice(&tile.pixels()[row * width..(row + 1) * width]);
        }
        let mut reference = super::Editor::default();
        let (_, expected) = reference.update(full(x + 1)?, &frame)?.unwrap();
        assert!(
            result.data() == expected.data(),
            "Incorrect backdrop patch at {x}"
        );
    }
    Ok(())
}

#[test]
fn measurement_and_paint_use_the_same_lines_and_original_offsets() -> anyhow::Result<()> {
    let mut label = json!({"kind":"text","id":"title","text":"ALPHA BETA GAMMA DELTA",
        "fontFamily":"Arial","fontSize":24,"lineHeight":40,"width":170,"height":80,
        "x":0,"y":0,"rotation":0});
    let shape: super::Shape = serde_json::from_value(label.clone())?;
    let layout = super::measure_text(&shape)?;
    assert_eq!(layout.height, 120.);
    assert_eq!(layout.lines.len(), 3);
    assert!(layout.width <= 170.);
    label["text"] = json!("ß🦀\nWide\n");
    label["textCase"] = json!("upper");
    label["textAutoResize"] = json!("width");
    let layout = super::measure_text(&serde_json::from_value(label)?)?;
    assert_eq!(
        layout
            .lines
            .iter()
            .map(|line| line.start)
            .collect::<Vec<_>>(),
        [0, 4, 9]
    );
    assert_eq!(layout.height, 120.);
    Ok(())
}

#[test]
fn soft_wraps_do_not_split_case_expansions() -> anyhow::Result<()> {
    let label = json!({"kind":"text","id":"title","text":"ßßA","textCase":"upper",
        "fontSize":24,"lineHeight":32,"width":1,"height":96,"x":0,"y":0,"rotation":0});
    let layout = super::measure_text(&serde_json::from_value(label)?)?;
    assert_eq!(layout.height, 96.);
    assert_eq!(
        layout
            .lines
            .iter()
            .map(|line| line.start)
            .collect::<Vec<_>>(),
        [0, 1, 2]
    );
    Ok(())
}

#[test]
fn retained_ranges_reject_missing_slots_and_embedded_changes() -> anyhow::Result<()> {
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let patch = |edits| {
        serde_json::from_value(json!({
            "view":{"x":0,"y":0,"pixels":1,"width":20,"height":20}, "edits":edits
        }))
    };
    for edit in [
        json!({"from":0,"count":3}),
        json!({"from":1,"count":2}),
        json!({"from":0,"count":2,"placement":[5,3,0]}),
    ] {
        let mut editor = super::Editor::default();
        let a = rectangle("#ff0000");
        let b = rectangle("#0000ff");
        editor.update(patch(json!([{"shape":a},{"shape":b}]))?, &frame)?;
        assert!(editor.update(patch(json!([edit]))?, &frame).is_err());
    }
    Ok(())
}

#[test]
fn opaque_blend_keeps_the_editor_grid_visible_between_and_behind_moved_objects()
-> anyhow::Result<()> {
    let frame = Frame {
        time: 0.,
        images: &HashMap::new(),
        videos: &HashMap::new(),
    };
    let mut editor = super::Editor::default();
    let patch = |edit| {
        serde_json::from_value(json!({
            "view":{"x":0,"y":0,"pixels":1,"width":100,"height":30,"grid":true,"background":"#0000ff"},
            "edits":[edit]
        }))
    };
    let layer = |id, x| {
        json!({"shape":{"id":id,"kind":"rectangle","x":x,"y":4,
        "width":10,"height":10,"rotation":0,"fill":"#ff0000","blendMode":"multiply"}})
    };
    let first = patch(json!({
        "shape":{"id":"g","kind":"group","x":0,"y":0,"width":100,"height":30,
        "rotation":0,"contentWidth":100,"contentHeight":30,"children":[]},
        "children":[layer("left",4),layer("right",80)]
    }))?;
    let (_, tile) = editor.update(first, &frame)?.unwrap();
    assert_eq!(tile.pixel(8, 8).unwrap().blue(), 0);
    assert_eq!(tile.pixel(8, 8).unwrap().alpha(), 255);
    assert_eq!(tile.pixel(50, 8).unwrap().alpha(), 0);
    let moved = patch(json!({"from":0,"children":[{"from":0,"placement":[30,4,0]},{"from":1}]}))?;
    let (area, tile) = editor.update(moved, &frame)?.unwrap();
    let sample = |x: u32| {
        tile.pixel(x - area.x() as u32, 8 - area.y() as u32)
            .unwrap()
    };
    assert_eq!(sample(8).alpha(), 0);
    assert_eq!(sample(34).alpha(), 255);
    Ok(())
}
