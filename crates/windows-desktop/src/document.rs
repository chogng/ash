//! One Office view per bridge. Only host-approved calls can select a document.
//! The application adapter supplies the collection and the bounded operations.
use super::automation::Object;
use anyhow::Context;
use anyhow::Result;
use anyhow::ensure;
use serde_json::Value;
use serde_json::json;
use std::path::Path;

pub(super) fn integer(value: &Value, min: i32, max: i32) -> Result<i32> {
    let n = i32::try_from(value.as_i64().context("expected integer")?)?;
    ensure!((min..=max).contains(&n), "out of range");
    Ok(n)
}

pub(super) fn line(value: &Value) -> Result<&str> {
    let text = value.as_str().context("expected text")?;
    ensure!(
        text.encode_utf16().count() <= 4096 && !text.chars().any(char::is_control),
        "invalid text"
    );
    Ok(text)
}

pub(super) fn color(value: &Value) -> Result<i32> {
    let s = line(value)?.strip_prefix('#').context("missing color")?;
    ensure!(
        s.len() == 6 && s.bytes().all(|c| c.is_ascii_hexdigit()),
        "invalid color"
    );
    Ok(i32::from_str_radix(s, 16)?
        .swap_bytes()
        .cast_unsigned()
        .wrapping_shr(8) as i32)
}

/// The host selects this implementation once, before receiving any tool data.
pub(super) trait OfficeDocument: Default {
    const COLLECTION: &'static str;
    const READS: &'static [&'static str];
    type Content;

    /// Load the operation's input before checking the stamp. None means too large.
    fn content(&self, doc: &Object, tool: Tool<'_>) -> Result<Option<Self::Content>>;
    fn read(&mut self, doc: &Object, tool: Tool<'_>, content: Self::Content) -> Result<Snapshot>;
    fn stamp(&self, doc: &Object, content: &Self::Content) -> Result<String>;
    fn edit(
        &mut self,
        app: &Object,
        doc: &Object,
        tool: Tool<'_>,
        content: Self::Content,
    ) -> Result<&'static str>;
}

pub(super) enum Snapshot {
    Ready { stamp: String, data: Value },
    Conflict,
    TooLarge,
}

#[derive(Clone, Copy)]
pub(super) struct Tool<'a> {
    pub name: &'a str,
    pub arguments: &'a Value,
    /// Only the host can supply an attachment outside the tool arguments.
    pub attachment: Option<&'a Value>,
}

impl Tool<'_> {
    fn for_document(mut self, selector: &str) -> Result<Self> {
        if self.name == "edit_documents" {
            let edits = self.arguments["edits"]
                .as_array()
                .context("missing edits")?;
            ensure!((1..=16).contains(&edits.len()), "invalid batch");
            let mut matching = edits.iter().filter(|edit| edit["document"] == selector);
            self.arguments = matching.next().context("missing document")?;
            ensure!(matching.next().is_none(), "duplicate target");
        }
        ensure!(self.arguments["document"] == selector, "changed document");
        Ok(self)
    }
}

pub(super) struct Session<D> {
    app: Option<Object>,
    selected: Option<Selection<D>>,
}

struct Selection<D> {
    document: Object,
    selector: String,
    full_name: String,
    stamp: Option<String>,
    adapter: D,
}

#[derive(Debug, PartialEq)]
enum Lookup<T> {
    Closed,
    Ambiguous,
    Unknown,
    Live(T),
}

impl<T> Lookup<T> {
    fn state(&self) -> &'static str {
        match self {
            Self::Closed => "closed",
            Self::Ambiguous => "ambiguous",
            Self::Unknown => "unknown",
            Self::Live(_) => "live",
        }
    }
}

fn lookup<T>(
    selector: &str,
    candidates: impl Iterator<Item = Result<(String, T)>>,
) -> Result<Lookup<T>> {
    let selector = selector.replace('/', "\\").to_lowercase();
    let mut found = Lookup::Closed;
    for item in candidates {
        let (name, doc) = item?;
        if name.to_lowercase() == selector {
            if matches!(found, Lookup::Live(_)) {
                return Ok(Lookup::Ambiguous);
            }
            found = Lookup::Live(doc);
        }
    }
    Ok(found)
}

fn outcome(kind: &str) -> Value {
    json!({"kind":kind})
}

impl<D: OfficeDocument> Session<D> {
    pub(super) fn new(app: Option<Object>) -> Self {
        Self {
            app,
            selected: None,
        }
    }

    fn find(&self, selector: &str) -> Result<Lookup<Object>> {
        ensure!(
            !selector.trim().is_empty()
                && selector.len() <= 16384
                && !selector.chars().any(char::is_control),
            "invalid document"
        );
        let Some(app) = self.app.as_ref() else {
            return Ok(Lookup::Closed);
        };
        if app.count("ProtectedViewWindows")? > 0 {
            return Ok(Lookup::Unknown);
        }
        let docs = app.object(D::COLLECTION)?;
        let field = if Path::new(selector).is_absolute() {
            "FullName"
        } else {
            "Name"
        };
        lookup(
            selector,
            (1..=docs.int("Count")?).map(|i| {
                let doc = docs.item(i)?;
                Ok((doc.string(field)?, doc))
            }),
        )
    }

    fn open(&mut self, tool: Tool<'_>) -> Result<Value> {
        if tool.name == "document_status" {
            let targets = tool.arguments["documents"]
                .as_array()
                .context("missing targets")?;
            ensure!((1..=32).contains(&targets.len()), "invalid targets");
            let mut documents = vec![];
            for target in targets {
                let selector = target.as_str().context("invalid target")?;
                let state = self.find(selector).unwrap_or(Lookup::Unknown).state();
                documents.push(json!({"document":selector,"state":state}));
            }
            return Ok(json!({"kind":"items","documents":documents}));
        }
        ensure!(D::READS.contains(&tool.name), "not a read");
        let selector = tool.arguments["document"].as_str().context("no selector")?;
        let found = self.find(selector)?;
        let Lookup::Live(document) = found else {
            return Ok(outcome(found.state()));
        };
        ensure!(document.count("Windows")? > 0, "no document window");
        let name = document.string("Name")?;
        self.selected = Some(Selection {
            full_name: document.string("FullName")?,
            selector: selector.to_owned(),
            document,
            stamp: None,
            adapter: D::default(),
        });
        Ok(json!({"kind":"document","name":name}))
    }

    pub(super) fn request(&mut self, message: &Value) -> Result<Value> {
        let call = &message["call"];
        let tool = Tool {
            name: call["name"].as_str().context("missing tool")?,
            arguments: &call["arguments"],
            attachment: message.get("attachment"),
        };
        let Some(selected) = self.selected.as_mut() else {
            return self.open(tool);
        };
        let app = self.app.as_ref().context("closed")?;
        let tool = tool.for_document(&selected.selector)?;
        let doc = &selected.document;
        ensure!(
            doc.count("Windows")? > 0
                && doc.string("FullName")? == selected.full_name
                && app.count("ProtectedViewWindows")? == 0,
            "target unavailable"
        );
        // A read replaces the previous snapshot. An edit consumes it even on failure.
        let previous = selected.stamp.take();
        let Some(content) = selected.adapter.content(doc, tool)? else {
            return Ok(outcome("tooLarge"));
        };
        if D::READS.contains(&tool.name) {
            return match selected.adapter.read(doc, tool, content)? {
                Snapshot::Ready { stamp, mut data } => {
                    data["stamp"] = json!(stamp);
                    selected.stamp = Some(stamp);
                    Ok(data)
                }
                Snapshot::Conflict => Ok(outcome("conflict")),
                Snapshot::TooLarge => Ok(outcome("tooLarge")),
            };
        }
        let Some(previous) = previous else {
            return Ok(outcome("conflict"));
        };
        if message["stamp"] != previous || selected.adapter.stamp(doc, &content)? != previous {
            return Ok(outcome("conflict"));
        }
        Ok(outcome(selected.adapter.edit(app, doc, tool, content)?))
    }
}

#[cfg(test)]
#[path = "document_tests.rs"]
mod tests;
