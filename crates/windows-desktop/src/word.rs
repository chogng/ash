//! Word's fixed read and edit operations for a pinned document.
use super::automation::Object;
use super::document::OfficeDocument;
use super::document::Snapshot;
use super::document::Tool;
use anyhow::Result;
use regex::Regex;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;
use std::sync::LazyLock;

mod edits;

#[derive(Default)]
pub(super) struct Word {
    formatted: Option<(i32, i32, String)>,
}

impl OfficeDocument for Word {
    const COLLECTION: &'static str = "Documents";
    const READS: &'static [&'static str] = &["read_document", "list_comments", "list_revisions"];

    type Content = String;

    fn content(&self, doc: &Object, _tool: Tool<'_>) -> Result<Option<String>> {
        body(doc)
    }

    fn read(&mut self, doc: &Object, _tool: Tool<'_>, text: String) -> Result<Snapshot> {
        // Word can lazily materialize formatting when reading the details.
        // Stamp the completed snapshot and recheck the text before exposing it.
        let details = self.details(doc)?;
        let stamp = self.stamp(doc, &text)?;
        if body(doc)?.as_deref() != Some(&text) {
            return Ok(Snapshot::Conflict);
        }
        Ok(Snapshot::Ready {
            stamp,
            data: json!({"kind":"text","content":text,"details":details}),
        })
    }

    fn stamp(&self, doc: &Object, _text: &String) -> Result<String> {
        static IDS: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(r#"(?s)<w:rsids>.*?</w:rsids>| w:rsid\w*="[0-9A-Fa-f]+""#).unwrap()
        });
        let xml = doc.object("Content")?.string("WordOpenXML")?;
        let mut hash = Sha256::new();
        hash.update(IDS.replace_all(&xml, "").as_bytes());
        hash.update([doc.flag("TrackRevisions")? as u8]);
        Ok(format!("{:x}", hash.finalize()))
    }

    fn edit(
        &mut self,
        app: &Object,
        doc: &Object,
        tool: Tool<'_>,
        text: String,
    ) -> Result<&'static str> {
        let name = match tool.name {
            "edit_documents" => "replace_text",
            name => name,
        };
        if doc.flag("ReadOnly")?
            || doc.int("ProtectionType")? != -1
            || ((doc.flag("TrackRevisions")? || doc.count("Revisions")? > 0)
                && !matches!(
                    name,
                    "track_changes"
                        | "accept_revision"
                        | "reject_revision"
                        | "add_comment"
                        | "delete_comment"
                        | "suggest_edit"
                ))
        {
            return Ok("protected");
        }
        let undo = app.object("UndoRecord")?;
        if undo.flag("IsRecordingCustomRecord")? {
            return Ok("busy");
        }
        undo.call("StartCustomRecord", vec!["Ash".into()])?;
        let result = self.apply(doc, name, tool.arguments, &text);
        undo.call("EndCustomRecord", vec![])?;
        Ok(result.unwrap_or("failed"))
    }
}

fn body(document: &Object) -> Result<Option<String>> {
    let range = document.object("Content")?;
    if range.int("End")? > 524289 {
        return Ok(None);
    }
    let mut text = range.string("Text")?;
    if text.ends_with('\r') {
        text.pop();
    }
    Ok(Some(text.replace('\r', "\n")))
}

fn preview(range: &Object) -> Result<String> {
    let text = range.string("Text")?;
    Ok(text
        .chars()
        .take(120)
        .collect::<String>()
        .trim_end_matches('\r')
        .to_owned())
}

fn font(range: &Object) -> Result<Value> {
    let f = range.object("Font")?;
    Ok(json!({"font":f.string("Name")?,"size":f.number("Size")?,
        "bold":f.int("Bold")?,"italic":f.int("Italic")?,"underline":f.int("Underline")?,"color":f.int("Color")?}))
}

impl Word {
    fn details(&mut self, doc: &Object) -> Result<Value> {
        let comments = doc.object("Comments")?;
        let revisions = doc.object("Revisions")?;
        let sections = doc.object("Sections")?;
        let paragraphs = doc.object("Paragraphs")?;
        let mut details = json!({
            "paragraphCount":paragraphs.int("Count")?,"tracking":doc.flag("TrackRevisions")?,
            "tables":doc.count("Tables")?,"images":doc.count("InlineShapes")?,
            "commentCount":comments.int("Count")?,"revisionCount":revisions.int("Count")?,
            "sectionCount":sections.int("Count")?
        });
        let mut list = vec![];
        for i in 1..=comments.int("Count")?.min(20) {
            let item = comments.item(i)?;
            list.push(json!({"index":i,"text":preview(&item.object("Range")?)?,"target":preview(&item.object("Scope")?)?}));
        }
        details["comments"] = Value::Array(list);
        let mut list = vec![];
        for i in 1..=revisions.int("Count")?.min(20) {
            let item = revisions.item(i)?;
            list.push(
                json!({"index":i,"type":item.int("Type")?,"text":preview(&item.object("Range")?)?}),
            );
        }
        details["revisions"] = Value::Array(list);
        let mut list = vec![];
        for i in 1..=sections.int("Count")?.min(5) {
            let section = sections.item(i)?;
            let mut data = json!({"index":i});
            for (key, field) in [("header", "Headers"), ("footer", "Footers")] {
                let part = section.object(field)?.item(1)?;
                if part.flag("Exists")? {
                    data[key] = json!(preview(&part.object("Range")?)?);
                }
            }
            list.push(data);
        }
        details["sections"] = Value::Array(list);
        let mut list = vec![];
        for i in 1..=paragraphs.int("Count")?.min(12) {
            let p = paragraphs.item(i)?;
            let range = p.object("Range")?;
            let mut data = font(&range)?;
            data["style"] = json!(p.object("Style")?.string("NameLocal")?);
            data["index"] = json!(i);
            data["align"] = json!(p.int("Alignment")?);
            data["highlight"] = json!(range.int("HighlightColorIndex")?);
            for (key, field) in [
                ("spaceBefore", "SpaceBefore"),
                ("spaceAfter", "SpaceAfter"),
                ("leftIndent", "LeftIndent"),
                ("firstLineIndent", "FirstLineIndent"),
                ("pageBreakBefore", "PageBreakBefore"),
                ("keepTogether", "KeepTogether"),
                ("keepWithNext", "KeepWithNext"),
            ] {
                data[key] = json!(p.number(field)?);
            }
            list.push(data);
        }
        details["paragraphs"] = Value::Array(list);
        if let Some((start, end, target)) = self.formatted.take() {
            let range = doc.invoke_object("Range", vec![start.into(), end.into()])?;
            if range.string("Text")? == target {
                let mut data = font(&range)?;
                data["start"] = json!(start);
                data["end"] = json!(end);
                details["lastFormat"] = data;
            }
        }
        Ok(details)
    }
}
