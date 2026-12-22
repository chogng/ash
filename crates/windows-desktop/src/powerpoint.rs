//! Named PowerPoint presentations. Shape IDs are resolved only within the
//! requested slide of a freshly checked snapshot.
use super::automation::Object;
use super::document::OfficeDocument;
use super::document::Snapshot;
use super::document::Tool;
use anyhow::Result;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;

mod edits;

#[derive(Default)]
pub(super) struct PowerPoint;

pub(super) struct Deck {
    content: String,
    details: Value,
}

fn has_table(shape: &Object) -> Result<bool> {
    Ok(shape.int("HasTable")? == -1) // codespell:ignore hastable
}

fn text_range(shape: &Object) -> Result<Option<Object>> {
    if shape.int("HasTextFrame")? != -1
        || (shape.int("Type")? == 14
            && (13..=16).contains(&shape.object("PlaceholderFormat")?.int("Type")?))
    {
        return Ok(None);
    }
    let frame = shape.object("TextFrame")?;
    if frame.int("HasText")? != -1 {
        return Ok(None);
    }
    Ok(Some(frame.object("TextRange")?))
}

fn fill_color(fill: &Object) -> Result<Value> {
    if fill.int("Type")? == 1 && fill.int("Visible")? != 0 {
        Ok(json!(fill.object("ForeColor")?.int("RGB")?))
    } else {
        Ok(Value::Null)
    }
}

fn table_data(item: &mut Value, table: &Object) -> Result<()> {
    let rows = table.count("Rows")?;
    let cols = table.count("Columns")?;
    item["rowCount"] = json!(rows);
    item["columnCount"] = json!(cols);
    if rows <= 30 && cols <= 12 {
        let mut texts = vec![];
        let mut fills = vec![];
        for r in 1..=rows {
            let mut text = vec![];
            let mut fill = vec![];
            for c in 1..=cols {
                let cell = table
                    .invoke_object("Cell", vec![r.into(), c.into()])?
                    .object("Shape")?;
                text.push(
                    cell.object("TextFrame")?
                        .object("TextRange")?
                        .string("Text")?,
                );
                fill.push(fill_color(&cell.object("Fill")?)?);
            }
            texts.push(text);
            fills.push(fill);
        }
        item["rows"] = json!(texts);
        item["fillsBgr"] = json!(fills);
    }
    Ok(())
}

fn shape_data(shape: &Object) -> Result<Value> {
    let kind = shape.int("Type")?;
    let mut item = json!({
        "shapeId":shape.int("Id")?, "type":kind,"left":shape.number("Left")?,"top":shape.number("Top")?,
        "width":shape.number("Width")?,"height":shape.number("Height")?,"rotation":shape.number("Rotation")?,
        "zOrder":shape.int("ZOrderPosition")?
    });
    if matches!(kind, 1 | 17) {
        item["fillBgr"] = fill_color(&shape.object("Fill")?)?;
        let line = shape.object("Line")?;
        if line.int("Visible")? == -1 {
            item["lineBgr"] = json!(line.object("ForeColor")?.int("RGB")?);
            item["weight"] = json!(line.number("Weight")?);
        }
    }
    if has_table(shape)? {
        table_data(&mut item, &shape.object("Table")?)?;
    } else if let Some(range) = text_range(shape)? {
        let font = range.object("Font")?;
        let paragraph = range.object("ParagraphFormat")?;
        item["text"] = json!(range.string("Text")?);
        item["font"] = json!(font.string("Name")?);
        item["size"] = json!(font.number("Size")?);
        item["bold"] = json!(font.int("Bold")?);
        item["italic"] = json!(font.int("Italic")?);
        item["colorBgr"] = json!(font.object("Color")?.int("RGB")?);
        item["align"] = json!(paragraph.int("Alignment")?);
        item["bullets"] = json!(paragraph.object("Bullet")?.int("Visible")?);
    }
    Ok(item)
}

impl OfficeDocument for PowerPoint {
    const COLLECTION: &'static str = "Presentations";
    const READS: &'static [&'static str] = &["read_presentation"];
    type Content = Deck;

    fn content(&self, deck: &Object, _tool: Tool<'_>) -> Result<Option<Deck>> {
        let slides = deck.object("Slides")?;
        let count = slides.int("Count")?;
        if count > 300 {
            return Ok(None);
        }
        let page = deck.object("PageSetup")?;
        let mut total = 0;
        let mut content = String::new();
        for i in 1..=count {
            let slide = slides.item(i)?;
            let shapes = slide.object("Shapes")?;
            let n = shapes.int("Count")?;
            total += n;
            if total > 512 {
                return Ok(None);
            }
            let mut texts = vec![];
            let mut objects = vec![];
            let mut bytes = content.len();
            for j in 1..=n {
                let item = shape_data(&shapes.item(j)?)?;
                bytes += item.to_string().len();
                if bytes > 524288 {
                    return Ok(None);
                }
                if item["text"].is_string() {
                    texts.push(item);
                } else {
                    objects.push(item);
                }
            }
            let master = slide.int("FollowMasterBackground")? != 0;
            let mut entry = json!({"slide":i,"slideId":slide.int("SlideID")?,
                "hidden":slide.object("SlideShowTransition")?.int("Hidden")?!=0,
                "shapeCount":n,"textShapes":texts,"objects":objects,"followMaster":master});
            if !master {
                entry["backgroundBgr"] = fill_color(&slide.object("Background")?.object("Fill")?)?;
            }
            content.push_str(&entry.to_string());
            content.push('\n');
            if content.len() > 524288 {
                return Ok(None);
            }
        }
        let details = json!({"slideCount":count,"shapeCount":total,"width":page.number("SlideWidth")?,
            "height":page.number("SlideHeight")?,"readOnly":deck.int("ReadOnly")?!=0});
        Ok(Some(Deck { content, details }))
    }

    fn read(&mut self, doc: &Object, _tool: Tool<'_>, deck: Deck) -> Result<Snapshot> {
        let stamp = self.stamp(doc, &deck)?;
        Ok(Snapshot::Ready {
            stamp,
            data: json!({"kind":"text","content":deck.content,"details":deck.details}),
        })
    }

    fn stamp(&self, _doc: &Object, deck: &Deck) -> Result<String> {
        let mut hash = Sha256::new();
        hash.update(deck.details.to_string());
        hash.update(&deck.content);
        Ok(format!("{:x}", hash.finalize()))
    }

    fn edit(
        &mut self,
        app: &Object,
        doc: &Object,
        tool: Tool<'_>,
        deck: Deck,
    ) -> Result<&'static str> {
        if doc.int("ReadOnly")? != 0 {
            return Ok("protected");
        }
        edits::apply(app, doc, tool, &deck.details)
    }
}
