//! Bounded mutations. Strings are document data, never automation member
//! names, paths, commands, macros, fields or links.
use super::Object;
use super::Word;
use super::body;
use crate::document::color;
use crate::document::integer;
use crate::document::line;
use anyhow::Context;
use anyhow::Result;
use anyhow::bail;
use anyhow::ensure;
use base64::Engine;
use serde_json::Value;

fn unique(text: &str, phrase: &str) -> Result<(i32, i32)> {
    let at = text.find(phrase).context("no match")?;
    ensure!(
        !phrase.is_empty()
            && text.rfind(phrase) == Some(at)
            && !phrase.chars().any(char::is_control),
        "ambiguous range"
    );
    let start = text[..at].encode_utf16().count() as i32;
    Ok((start, start + phrase.encode_utf16().count() as i32))
}

fn simple(range: &Object) -> Result<bool> {
    for member in ["Fields", "InlineShapes", "ContentControls", "OMaths"] {
        if range.count(member)? > 0 {
            return Ok(false);
        }
    }
    for code in [44, 45] {
        if bool::try_from(&range.call("Information", vec![code.into()])?)? {
            return Ok(false);
        }
    }
    Ok(true)
}

fn range(doc: &Object, start: i32, end: i32) -> Result<Object> {
    doc.invoke_object("Range", vec![start.into(), end.into()])
}

fn append_range(doc: &Object) -> Result<Object> {
    let end = doc.object("Content")?.int("End")? - 1;
    let at = range(doc, end, end)?;
    if end > 0
        && doc
            .object("Paragraphs")?
            .object("Last")?
            .object("Range")?
            .string("Text")?
            != "\r"
    {
        at.call("InsertBefore", vec!["\r".into()])?;
        at.call("Collapse", vec![0.into()])?;
    }
    Ok(at)
}

fn replace(doc: &Object, name: &str, args: &Value, text: &str) -> Result<&'static str> {
    let units: Vec<_> = text.encode_utf16().collect();
    let mut edits = vec![];
    if name == "batch_edit_text" {
        let changes = args["changes"].as_array().context("invalid batch")?;
        ensure!((1..=100).contains(&changes.len()), "invalid batch size");
        for c in changes {
            let start = integer(&c["start"], 0, units.len() as i32)?;
            edits.push((
                start,
                integer(&c["end"], start, units.len() as i32)?,
                c["text"].as_str().context("missing text")?,
            ));
        }
    } else {
        let (start, end) = if name == "append_text" {
            (units.len() as i32, units.len() as i32)
        } else {
            unique(text, args["target"].as_str().context("missing target")?)?
        };
        let next = if name == "delete_text" {
            ""
        } else {
            args["text"].as_str().context("missing text")?
        };
        edits.push((start, end, next));
    }
    let mut previous = (-1, -1);
    let mut size = text.len();
    let mut ranges = vec![];
    for (start, end, next) in edits {
        ensure!(
            start > previous.0
                && start >= previous.1
                && !next
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\t' | '\n')),
            "invalid edit"
        );
        previous = (start, end);
        let old = String::from_utf16(&units[start as usize..end as usize])?;
        let r = range(doc, start, end)?;
        if (old.is_empty() && end != units.len() as i32)
            || (!old.is_empty() && unique(text, &old).ok() != Some((start, end)))
            || r.string("Text")? != old
            || !simple(&r)?
        {
            return Ok("protected");
        }
        let mut next = next.replace('\n', "\r");
        if start == end && !text.is_empty() {
            next.insert(0, '\r');
        }
        size = size - old.len() + next.len();
        ranges.push((r, next));
    }
    if size > 524288 {
        return Ok("tooLarge");
    }
    if body(doc)?.as_deref() != Some(text) {
        return Ok("conflict");
    }
    for (r, value) in ranges.into_iter().rev() {
        r.set("Text", value.as_str())?;
    }
    Ok("applied")
}

impl Word {
    pub(super) fn apply(
        &mut self,
        doc: &Object,
        name: &str,
        args: &Value,
        text: &str,
    ) -> Result<&'static str> {
        let index = |key: &str| integer(&args[key], 1, 65535);
        let flag = |key: &str| args[key].as_bool().context("invalid flag");
        let target = || -> Result<(Object, i32, i32)> {
            let phrase = line(&args["target"])?;
            let (start, end) = unique(text, phrase)?;
            let r = range(doc, start, end)?;
            ensure!(
                r.string("Text")? == phrase && simple(&r)?,
                "protected range"
            );
            Ok((r, start, end))
        };
        match name {
            "replace_text" | "delete_text" | "append_text" | "batch_edit_text" => {
                return replace(doc, name, args, text);
            }
            "format_text" => {
                let (r, start, end) = target()?;
                let f = r.object("Font")?;
                if !args["font"].is_null() {
                    let family = line(&args["font"])?;
                    ensure!(!family.is_empty() && family.len() <= 256, "invalid font");
                    f.set("Name", family)?;
                }
                if !args["size"].is_null() {
                    f.set("Size", integer(&args["size"], 1, 1638)? as f32)?;
                }
                for (key, field) in [
                    ("bold", "Bold"),
                    ("italic", "Italic"),
                    ("underline", "Underline"),
                ] {
                    if !args[key].is_null() {
                        f.set(
                            field,
                            if flag(key)? {
                                if key == "underline" { 1 } else { -1 }
                            } else {
                                0
                            },
                        )?;
                    }
                }
                if !args["color"].is_null() {
                    f.set("Color", color(&args["color"])?)?;
                }
                self.formatted = Some((start, end, line(&args["target"])?.to_owned()));
            }
            "insert_paragraph" => {
                let r = target()?.0.object("Paragraphs")?.item(1)?.object("Range")?;
                if r.count("Tables")? > 0
                    || r.count("Comments")? > 0
                    || !simple(&r)?
                    || r.string("Text")?.contains('\x0c')
                {
                    return Ok("protected");
                }
                let value = line(&args["text"])?;
                match args["position"].as_str() {
                    Some("before") => {
                        r.call("Collapse", vec![1.into()])?;
                        r.call("InsertBefore", vec![format!("{value}\r").as_str().into()])?;
                    }
                    Some("after") => {
                        let at = r.int("End")? - 1;
                        range(doc, at, at)?
                            .call("InsertAfter", vec![format!("\r{value}").as_str().into()])?;
                    }
                    _ => return Ok("invalid"),
                }
            }
            "format_paragraph" | "set_pagination" | "set_paragraph_style" => {
                let p = target()?.0.object("Paragraphs")?.item(1)?;
                if name == "set_paragraph_style" {
                    let style = doc
                        .object("Styles")?
                        .item(-1 - integer(&args["level"], 0, 9)?)?;
                    p.set("Style", style.variant())?;
                } else if name == "set_pagination" {
                    for (key, field) in [
                        ("pageBreakBefore", "PageBreakBefore"),
                        ("keepTogether", "KeepTogether"),
                        ("keepWithNext", "KeepWithNext"),
                    ] {
                        if !args[key].is_null() {
                            p.set(field, -i32::from(flag(key)?))?;
                        }
                    }
                } else {
                    if !args["align"].is_null() {
                        let value = match line(&args["align"])? {
                            "left" => 0,
                            "center" => 1,
                            "right" => 2,
                            "justify" => 3,
                            _ => return Ok("invalid"),
                        };
                        p.set("Alignment", value)?;
                    }
                    for (key, field, min, max) in [
                        ("spaceBefore", "SpaceBefore", 0, 1584),
                        ("spaceAfter", "SpaceAfter", 0, 1584),
                        ("leftIndent", "LeftIndent", 0, 360),
                        ("firstLineIndent", "FirstLineIndent", -360, 360),
                    ] {
                        if !args[key].is_null() {
                            p.set(field, integer(&args[key], min, max)? as f32)?;
                        }
                    }
                }
            }
            "highlight_text" => {
                let code = match line(&args["color"])? {
                    "none" => 0,
                    "cyan" => 3,
                    "green" => 4,
                    "pink" => 5,
                    "yellow" => 7,
                    _ => return Ok("invalid"),
                };
                target()?.0.set("HighlightColorIndex", code)?;
            }
            "add_comment" => {
                doc.object("Comments")?.call(
                    "Add",
                    vec![target()?.0.variant(), line(&args["text"])?.into()],
                )?;
            }
            "delete_comment" => {
                doc.object("Comments")?
                    .item(index("index")?)?
                    .call("Delete", vec![])?;
            }
            "track_changes" => doc.set("TrackRevisions", flag("enabled")?)?,
            "suggest_edit" => {
                let r = target()?.0;
                let value = line(&args["text"])?;
                let original = doc.flag("TrackRevisions")?;
                doc.set("TrackRevisions", true)?;
                let result = r.set("Text", value);
                doc.set("TrackRevisions", original)?;
                result?;
            }
            "accept_revision" | "reject_revision" => {
                let verb = if name == "accept_revision" {
                    "Accept"
                } else {
                    "Reject"
                };
                doc.object("Revisions")?
                    .item(index("index")?)?
                    .call(verb, vec![])?;
            }
            "set_header" | "set_footer" => {
                let section = index("section")?;
                let parts = doc.object("Sections")?;
                let field = if name == "set_header" {
                    "Headers"
                } else {
                    "Footers"
                };
                let part = |i: i32| parts.item(i)?.object(field)?.item(1);
                let current = part(section)?;
                if (section > 1 && current.flag("LinkToPrevious")?)
                    || (section < parts.int("Count")?
                        && part(section + 1)?.flag("LinkToPrevious")?)
                {
                    return Ok("protected");
                }
                let r = current.object("Range")?;
                if current.flag("Exists")?
                    && (current.count("Shapes")? > 0
                        || r.count("Tables")? > 0
                        || r.count("Paragraphs")? != 1
                        || r.count("Comments")? > 0
                        || !simple(&r)?)
                {
                    return Ok("protected");
                }
                r.set("Text", line(&args["text"])?)?;
            }
            "insert_image" => insert_image(doc, args)?,
            "insert_table" | "set_table_header" | "shade_cell" | "set_cell" | "add_row"
            | "add_column" | "delete_row" | "delete_column" => return table(doc, name, args),
            _ => return Ok("invalid"),
        }
        Ok("applied")
    }
}

fn insert_image(doc: &Object, args: &Value) -> Result<()> {
    let width = integer(&args["width"], 1, 500)?;
    let png = args["png"].as_str().context("missing PNG")?;
    ensure!(png.len() <= 131000, "oversized image");
    let bytes = base64::engine::general_purpose::STANDARD.decode(png)?;
    ensure!(
        bytes.len() >= 33 && bytes.starts_with(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR"),
        "invalid PNG"
    );
    let pixels_wide = u32::from_be_bytes(bytes[16..20].try_into()?);
    let pixels_high = u32::from_be_bytes(bytes[20..24].try_into()?);
    ensure!(
        (1..=4096).contains(&pixels_wide) && (1..=4096).contains(&pixels_high),
        "invalid dimensions"
    );
    let height = (width as u32 * pixels_high).div_ceil(pixels_wide);
    ensure!(height <= 1584, "image too tall");
    // Use a fixed WordML fragment. The only interpolated values are canonical
    // base64 and integers. No external relationship, filename or XML can come
    // from the request. Word consumes the embedded bytes in memory.
    let png = base64::engine::general_purpose::STANDARD.encode(bytes);
    let xml = format!(
        r##"<w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml" xmlns:v="urn:schemas-microsoft-com:vml">
<w:body><w:p><w:r><w:pict>
<w:binData w:name="wordml://image.png">{png}</w:binData>
<v:shape type="#_x0000_t75" style="width:{width}pt;height:{height}pt"><v:imagedata src="wordml://image.png"/></v:shape>
</w:pict></w:r></w:p></w:body></w:wordDocument>"##
    );
    let count = doc.count("InlineShapes")?;
    append_range(doc)?.call("InsertXML", vec![xml.as_str().into()])?;
    ensure!(
        doc.count("InlineShapes")? == count + 1,
        "image insertion failed"
    );
    let shape = doc.object("InlineShapes")?.item(count + 1)?;
    shape.set("LockAspectRatio", -1)?;
    shape.set("Width", width as f32)
}

fn table(doc: &Object, name: &str, args: &Value) -> Result<&'static str> {
    let tables = doc.object("Tables")?;
    if name == "insert_table" {
        let rows = args["rows"].as_array().context("missing table")?;
        ensure!((1..=50).contains(&rows.len()), "invalid rows");
        let cols = rows[0].as_array().context("missing columns")?.len();
        ensure!((1..=20).contains(&cols), "invalid columns");
        for row in rows {
            ensure!(
                row.as_array()
                    .is_some_and(|r| r.len() == cols && r.iter().all(|v| line(v).is_ok())),
                "invalid cells"
            );
        }
        let table = tables.invoke_object(
            "Add",
            vec![
                append_range(doc)?.variant(),
                (rows.len() as i32).into(),
                (cols as i32).into(),
            ],
        )?;
        table.object("Borders")?.set("Enable", 1)?;
        for (i, row) in rows.iter().enumerate() {
            for j in 0..cols {
                table
                    .invoke_object("Cell", vec![(i as i32 + 1).into(), (j as i32 + 1).into()])?
                    .object("Range")?
                    .set("Text", line(&row[j])?)?;
            }
        }
        return Ok("applied");
    }
    let t = tables.item(integer(&args["table"], 1, tables.int("Count")?)?)?;
    if !t.flag("Uniform")? || t.count("Tables")? > 0 || t.int("NestingLevel")? != 1 {
        return Ok("protected");
    }
    let rows = t.object("Rows")?;
    let cols = t.object("Columns")?;
    let row = || integer(&args["row"], 1, rows.int("Count")?);
    let col = || integer(&args["column"], 1, cols.int("Count")?);
    match name {
        "set_table_header" => rows.item(1)?.set(
            "HeadingFormat",
            -i32::from(args["enabled"].as_bool().context("invalid header flag")?),
        )?,
        "set_cell" | "shade_cell" => {
            let cell = t.invoke_object("Cell", vec![row()?.into(), col()?.into()])?;
            if name == "set_cell" {
                let r = cell.object("Range")?;
                if r.count("Paragraphs")? != 1 || r.count("Comments")? > 0 || !simple(&r)? {
                    return Ok("protected");
                }
                r.set("Text", line(&args["text"])?)?;
            } else {
                cell.object("Shading")?
                    .set("BackgroundPatternColor", color(&args["color"])?)?;
            }
        }
        "add_row" => {
            rows.call("Add", vec![])?;
        }
        "add_column" => {
            cols.call("Add", vec![])?;
        }
        "delete_row" | "delete_column" => {
            let (collection, i) = if name == "delete_row" {
                (&rows, row()?)
            } else {
                (&cols, col()?)
            };
            if collection.int("Count")? <= 1 {
                return Ok("protected");
            }
            let cells = collection.item(i)?.object("Cells")?;
            for n in 1..=cells.int("Count")? {
                let r = cells.item(n)?.object("Range")?;
                if r.count("Comments")? > 0 || !simple(&r)? {
                    return Ok("protected");
                }
            }
            collection.item(i)?.call("Delete", vec![])?;
        }
        _ => bail!("unknown table operation"),
    }
    Ok("applied")
}
