use super::Object;
use super::Tool;
use super::has_table;
use super::text_range;
use crate::document::color;
use crate::document::integer;
use crate::document::line;
use anyhow::Context;
use anyhow::Result;
use anyhow::bail;
use anyhow::ensure;
use serde_json::Value;

fn solid(fill: &Object, rgb: i32) -> Result<()> {
    fill.set("Visible", -1)?;
    fill.call("Solid", vec![])?;
    fill.object("ForeColor")?.set("RGB", rgb)
}

fn style(text: &Object, args: &Value) -> Result<()> {
    let font = text.object("Font")?;
    for (key, member) in [("bold", "Bold"), ("italic", "Italic")] {
        if let Some(v) = args.get(key) {
            font.set(member, -i32::from(v.as_bool().context("invalid flag")?))?;
        }
    }
    if let Some(v) = args.get("size") {
        font.set("Size", integer(v, 1, 400)? as f32)?;
    }
    if let Some(v) = args.get("font") {
        let name = line(v)?;
        ensure!(
            !name.is_empty() && name.encode_utf16().count() <= 64,
            "invalid font"
        );
        font.set("Name", name)?;
    }
    if let Some(v) = args.get("color") {
        font.object("Color")?.set("RGB", color(v)?)?;
    }
    if let Some(v) = args.get("align") {
        let align = match line(v)? {
            "left" => 1,
            "center" => 2,
            "right" => 3,
            _ => bail!("invalid alignment"),
        };
        text.object("ParagraphFormat")?.set("Alignment", align)?;
    }
    Ok(())
}

fn box_text(v: &Value) -> Result<String> {
    let s = v.as_str().context("missing text")?;
    ensure!(
        !s.is_empty()
            && s.encode_utf16().count() <= 8192
            && !s.chars().any(|c| c.is_control() && c != '\n'),
        "invalid text"
    );
    Ok(s.replace('\n', "\r"))
}

fn add_box(shapes: &Object, [x, y, w, h]: [f32; 4], text: &str, size: f32) -> Result<Object> {
    let shape = shapes.invoke_object(
        "AddTextbox",
        vec![1.into(), x.into(), y.into(), w.into(), h.into()],
    )?;
    let frame = shape.object("TextFrame")?;
    frame.set("AutoSize", 0)?;
    frame.set("WordWrap", -1)?;
    let range = frame.object("TextRange")?;
    range.set("Text", text)?;
    range.object("Font")?.set("Size", size)?;
    Ok(range)
}

fn placement(args: &Value, width: f32, height: f32) -> Result<[f32; 4]> {
    let x = integer(&args["left"], 0, 4032)? as f32;
    let y = integer(&args["top"], 0, 4032)? as f32;
    let w = integer(&args["width"], 1, 4032)? as f32;
    let h = integer(&args["height"], 1, 4032)? as f32;
    ensure!(x + w <= width && y + h <= height, "outside slide");
    Ok([x, y, w, h])
}

fn cell_text(v: &Value) -> Result<&str> {
    let s = line(v)?;
    ensure!(s.encode_utf16().count() <= 512, "cell too large");
    Ok(s)
}

fn add_table(shapes: &Object, [x, y, w, h]: [f32; 4], args: &Value) -> Result<()> {
    let rows = args["rows"].as_array().context("missing rows")?;
    ensure!((1..=30).contains(&rows.len()), "bad height");
    let n = rows[0].as_array().context("missing cells")?.len();
    ensure!((1..=12).contains(&n), "bad width");
    for row in rows {
        let row = row.as_array().context("bad row")?;
        ensure!(row.len() == n, "ragged table");
        for cell in row {
            cell_text(cell)?;
        }
    }
    let fill = args.get("headerFill").map(color).transpose()?;
    let table = shapes
        .invoke_object(
            "AddTable",
            vec![
                (rows.len() as i32).into(),
                (n as i32).into(),
                x.into(),
                y.into(),
                w.into(),
                h.into(),
            ],
        )?
        .object("Table")?;
    for (r, row) in rows.iter().enumerate() {
        for c in 0..n {
            let shape = table
                .invoke_object("Cell", vec![(r as i32 + 1).into(), (c as i32 + 1).into()])?
                .object("Shape")?;
            shape
                .object("TextFrame")?
                .object("TextRange")?
                .set("Text", cell_text(&row[c])?)?;
            if r == 0
                && let Some(rgb) = fill
            {
                solid(&shape.object("Fill")?, rgb)?;
            }
        }
    }
    Ok(())
}

fn shape_by_id(shapes: &Object, id: i32) -> Result<Object> {
    let mut result = None;
    for i in 1..=shapes.int("Count")? {
        let shape = shapes.item(i)?;
        if shape.int("Id")? == id {
            ensure!(result.is_none(), "duplicate shape");
            result = Some(shape);
        }
    }
    result.context("missing shape")
}

pub(super) fn apply(
    app: &Object,
    doc: &Object,
    tool: Tool<'_>,
    details: &Value,
) -> Result<&'static str> {
    let args = tool.arguments;
    let count = integer(&details["slideCount"], 0, 300)?;
    let total = integer(&details["shapeCount"], 0, 512)?;
    let width = details["width"].as_f64().context("width")? as f32;
    let height = details["height"].as_f64().context("height")? as f32;
    let slides = doc.object("Slides")?;
    let begin = || app.call("StartNewUndoEntry", vec![]);
    if matches!(tool.name, "add_slide" | "add_blank_slide") {
        if count >= 300 {
            return Ok("tooLarge");
        }
        let mut content = None;
        if tool.name == "add_slide" {
            let title = line(&args["title"])?;
            ensure!(!title.is_empty(), "empty title");
            let body = args.get("body").map(box_text).transpose()?;
            if total + 1 + i32::from(body.is_some()) > 512 {
                return Ok("tooLarge");
            }
            content = Some((title, body));
        }
        begin()?;
        let slide = slides.invoke_object("Add", vec![(count + 1).into(), 12.into()])?;
        if let Some((title, body)) = content {
            let shapes = slide.object("Shapes")?;
            add_box(
                &shapes,
                [width * 0.06, height * 0.06, width * 0.88, height * 0.18],
                title,
                32.,
            )?;
            if let Some(body) = body {
                add_box(
                    &shapes,
                    [width * 0.06, height * 0.27, width * 0.88, height * 0.66],
                    &body,
                    20.,
                )?;
            }
        }
        return Ok("applied");
    }
    let slide = slides.item(integer(&args["slide"], 1, count)?)?;
    let shapes = slide.object("Shapes")?;
    let frame = || placement(args, width, height);
    let flag = |key: &str| {
        args[key]
            .as_bool()
            .map(|b| -i32::from(b))
            .context("invalid boolean")
    };
    if matches!(
        tool.name,
        "add_text_box" | "add_shape" | "add_table" | "add_image"
    ) && total >= 512
    {
        return Ok("tooLarge");
    }
    match tool.name {
        "duplicate_slide" => {
            if count >= 300 || total + shapes.int("Count")? > 512 {
                return Ok("tooLarge");
            }
            begin()?;
            slide.call("Duplicate", vec![])?;
        }
        "move_slide" => {
            let n = integer(&args["position"], 1, count)?;
            begin()?;
            slide.call("MoveTo", vec![n.into()])?;
        }
        "set_slide_hidden" => {
            begin()?;
            slide
                .object("SlideShowTransition")?
                .set("Hidden", flag("hidden")?)?;
        }
        "restore_master_background" => {
            begin()?;
            slide.set("FollowMasterBackground", -1)?;
        }
        "set_background" => {
            let rgb = color(&args["color"])?;
            begin()?;
            slide.set("FollowMasterBackground", 0)?;
            solid(&slide.object("Background")?.object("Fill")?, rgb)?;
        }
        "add_text_box" => {
            let text = box_text(&args["text"])?;
            begin()?;
            style(&add_box(&shapes, frame()?, &text, 18.)?, args)?;
        }
        "add_image" => {
            let (Some(image), Ok([x, y, w, h])) = (tool.attachment, frame()) else {
                return Ok("invalid");
            };
            let path = image["path"].as_str().context("missing picture")?;
            let pixels_w = integer(&image["width"], 1, 4096)? as f32;
            let pixels_h = integer(&image["height"], 1, 4096)? as f32;
            let scale = (w / pixels_w).min(h / pixels_h);
            let (width, height) = (scale * pixels_w, scale * pixels_h);
            let left = x + (w - width) / 2.;
            let top = y + (h - height) / 2.;
            begin()?;
            // LinkToFile = msoFalse, SaveWithDocument = msoTrue.
            let picture = shapes.invoke_object(
                "AddPicture",
                vec![
                    path.into(),
                    0.into(),
                    (-1).into(),
                    left.into(),
                    top.into(),
                    width.into(),
                    height.into(),
                ],
            )?;
            ensure!(picture.int("Type")? == 13, "picture was not embedded");
        }
        "add_shape" => {
            let typ = match line(&args["shape"])? {
                "rectangle" => 1,
                "roundedRectangle" => 5,
                "triangle" => 7,
                "ellipse" => 9,
                "rightArrow" => 33,
                _ => return Ok("invalid"),
            };
            let [x, y, w, h] = frame()?;
            let fill = color(&args["fill"])?;
            let outline = args.get("line").map(color).transpose()?;
            begin()?;
            let shape = shapes.invoke_object(
                "AddShape",
                vec![typ.into(), x.into(), y.into(), w.into(), h.into()],
            )?;
            solid(&shape.object("Fill")?, fill)?;
            let line = shape.object("Line")?;
            line.set("Visible", -i32::from(outline.is_some()))?;
            if let Some(rgb) = outline {
                line.object("ForeColor")?.set("RGB", rgb)?;
            }
        }
        "add_table" => {
            begin()?;
            add_table(&shapes, frame()?, args)?;
        }
        name => {
            let shape = shape_by_id(&shapes, integer(&args["shapeId"], 1, i32::MAX)?)?;
            let kind = shape.int("Type")?;
            match name {
                "set_shape_order" => {
                    let direction = match line(&args["order"])? {
                        "front" => 0,
                        "back" => 1,
                        "forward" => 2,
                        "backward" => 3,
                        _ => return Ok("invalid"),
                    };
                    begin()?;
                    shape.call("ZOrder", vec![direction.into()])?;
                }
                "rotate_shape" if matches!(kind, 1 | 13 | 17) => {
                    begin()?;
                    shape.set("Rotation", integer(&args["degrees"], 0, 359)? as f32)?;
                }
                "set_shape_fill" if matches!(kind, 1 | 17) => {
                    begin()?;
                    solid(&shape.object("Fill")?, color(&args["color"])?)?;
                }
                "set_shape_line" if matches!(kind, 1 | 17) => {
                    let weight = integer(&args["weight"], 1, 20)?;
                    let rgb = color(&args["color"])?;
                    begin()?;
                    let line = shape.object("Line")?;
                    line.set("Visible", -1)?;
                    line.object("ForeColor")?.set("RGB", rgb)?;
                    line.set("Weight", weight as f32)?;
                }
                "move_shape" if matches!(kind, 1 | 17) => {
                    if shape.int("LockAspectRatio")? != 0 {
                        return Ok("protected");
                    }
                    let [x, y, w, h] = frame()?;
                    begin()?;
                    for (member, value) in [("Width", w), ("Height", h), ("Left", x), ("Top", y)] {
                        shape.set(member, value)?;
                    }
                }
                "set_table_cell" | "set_table_cell_fill" if has_table(&shape)? => {
                    let table = shape.object("Table")?;
                    let rows = table.count("Rows")?;
                    let cols = table.count("Columns")?;
                    if rows > 30 || cols > 12 {
                        return Ok("protected");
                    }
                    let cell = table
                        .invoke_object(
                            "Cell",
                            vec![
                                integer(&args["row"], 1, rows)?.into(),
                                integer(&args["column"], 1, cols)?.into(),
                            ],
                        )?
                        .object("Shape")?;
                    begin()?;
                    if name == "set_table_cell" {
                        cell.object("TextFrame")?
                            .object("TextRange")?
                            .set("Text", cell_text(&args["text"])?)?;
                    } else {
                        solid(&cell.object("Fill")?, color(&args["color"])?)?;
                    }
                }
                "replace_text" | "format_text" | "set_bullets" => {
                    let Some(range) = text_range(&shape)? else {
                        return Ok("protected");
                    };
                    if name == "replace_text" {
                        let old = line(&args["target"])?;
                        let next = line(&args["text"])?;
                        let text = range.string("Text")?;
                        let Some(index) = text.find(old) else {
                            return Ok("invalid");
                        };
                        if old.is_empty() || next.is_empty() || text.rfind(old) != Some(index) {
                            return Ok("invalid");
                        }
                        let start = text[..index].encode_utf16().count() as i32 + 1;
                        let part = range.invoke_object(
                            "Characters",
                            vec![start.into(), (old.encode_utf16().count() as i32).into()],
                        )?;
                        if part.string("Text")? != old {
                            return Ok("conflict");
                        }
                        begin()?;
                        part.set("Text", next)?;
                    } else if name == "format_text" {
                        begin()?;
                        style(&range, args)?;
                    } else {
                        begin()?;
                        range
                            .object("ParagraphFormat")?
                            .object("Bullet")?
                            .set("Visible", flag("enabled")?)?;
                    }
                }
                _ => return Ok("invalid"),
            }
        }
    }
    Ok("applied")
}
