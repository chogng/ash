//! Convert the final reply to WordprocessingML once, before publishing the file.
//! Reply links and images are text only. Publication never opens external resources.

use pulldown_cmark::Event;
use pulldown_cmark::Options;
use pulldown_cmark::Parser;
use pulldown_cmark::Tag;
use pulldown_cmark::TagEnd;
use std::fmt::Write as _;
use std::io::Cursor;
use std::io::Write as _;
use zip::ZipWriter;
use zip::write::SimpleFileOptions;

const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PACKAGE: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CONTENT_TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>"#;

pub(super) fn encode(markdown: &str) -> std::io::Result<Vec<u8>> {
    let body = Body::render(markdown);
    let document = format!(
        r#"<w:document xmlns:w="{WORD}"><w:body>{body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="960" w:right="960" w:bottom="960" w:left="960"/></w:sectPr></w:body></w:document>"#
    );
    let mut styles = format!(
        r#"<w:styles xmlns:w="{WORD}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Microsoft YaHei"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>"#
    );
    for level in 1..=6 {
        let size = 43 - 3 * level;
        let outline = level - 1;
        write!(styles, r#"<w:style w:type="paragraph" w:styleId="Heading{level}"><w:name w:val="heading {level}"/><w:pPr><w:keepNext/><w:outlineLvl w:val="{outline}"/></w:pPr><w:rPr><w:b/><w:sz w:val="{size}"/></w:rPr></w:style>"#).unwrap();
    }
    styles.push_str("</w:styles>");
    let relationship = |kind: &str, target: &str| {
        format!(
            r#"<Relationships xmlns="{PACKAGE}"><Relationship Id="rId1" Type="{OFFICE}/{kind}" Target="{target}"/></Relationships>"#
        )
    };
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    for (path, part) in [
        ("[Content_Types].xml", CONTENT_TYPES),
        (
            "_rels/.rels",
            &relationship("officeDocument", "word/document.xml"),
        ),
        ("word/document.xml", &document),
        (
            "word/_rels/document.xml.rels",
            &relationship("styles", "styles.xml"),
        ),
        ("word/styles.xml", &styles),
    ] {
        zip.start_file(path, SimpleFileOptions::default())?;
        zip.write_all(part.as_bytes())?;
    }
    Ok(zip.finish()?.into_inner())
}

#[derive(Default)]
struct Body {
    xml: String,
    paragraph: bool,
    lists: Vec<Option<u64>>,
    formatting: Vec<&'static str>,
}

impl Body {
    fn render(source: &str) -> String {
        let mut body = Self::default();
        let options =
            Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH | Options::ENABLE_TASKLISTS;
        for event in Parser::new_ext(source, options) {
            match event {
                Event::Start(tag) => body.start(tag),
                Event::End(tag) => body.end(tag),
                Event::Text(text) | Event::Html(text) | Event::InlineHtml(text) => body.text(&text),
                Event::Code(text) => {
                    body.formatting.push(r#"<w:rFonts w:ascii="Courier New"/>"#);
                    body.text(&text);
                    body.formatting.pop();
                }
                Event::SoftBreak => body.text(" "),
                Event::HardBreak => {
                    body.open_paragraph();
                    body.xml.push_str("<w:r><w:br/></w:r>");
                }
                Event::Rule => {
                    body.close_paragraph();
                    body.xml.push_str(r#"<w:p><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="4"/></w:pBdr></w:pPr></w:p>"#);
                }
                Event::TaskListMarker(checked) => body.text(if checked { "☑ " } else { "☐ " }),
                Event::FootnoteReference(label)
                | Event::InlineMath(label)
                | Event::DisplayMath(label) => body.text(&label),
            }
        }
        body.close_paragraph();
        if body.xml.is_empty() {
            body.xml.push_str("<w:p/>");
        }
        body.xml
    }

    fn open_paragraph(&mut self) {
        if !self.paragraph {
            self.xml.push_str("<w:p>");
            self.paragraph = true;
        }
    }

    fn close_paragraph(&mut self) {
        if self.paragraph {
            self.xml.push_str("</w:p>");
            self.paragraph = false;
        }
    }

    fn start(&mut self, tag: Tag<'_>) {
        match tag {
            Tag::Heading { level, .. } => {
                self.open_paragraph();
                write!(
                    self.xml,
                    r#"<w:pPr><w:pStyle w:val="Heading{}"/></w:pPr>"#,
                    level as u8
                )
                .unwrap();
            }
            Tag::List(start) => {
                self.close_paragraph();
                self.lists.push(start);
            }
            Tag::Item => {
                self.open_paragraph();
                write!(
                    self.xml,
                    r#"<w:pPr><w:ind w:left="{}" w:hanging="240"/></w:pPr>"#,
                    self.lists.len().min(16) * 360
                )
                .unwrap();
                if let Some(Some(n)) = self.lists.last_mut() {
                    let marker = format!("{n}. ");
                    *n = n.saturating_add(1);
                    self.text(&marker);
                } else {
                    self.text("• ");
                }
            }
            Tag::Table(columns) => {
                self.close_paragraph();
                self.xml.push_str(
                    r#"<w:tbl><w:tblPr><w:tblW w:type="pct" w:w="5000"/></w:tblPr><w:tblGrid>"#,
                );
                for _ in columns {
                    self.xml.push_str(r#"<w:gridCol w:w="2000"/>"#);
                }
                self.xml.push_str("</w:tblGrid>");
            }
            Tag::TableHead | Tag::TableRow => self.xml.push_str("<w:tr>"),
            Tag::TableCell => {
                self.xml.push_str("<w:tc>");
                self.open_paragraph();
            }
            Tag::Strong => self.formatting.push("<w:b/>"),
            Tag::Emphasis => self.formatting.push("<w:i/>"),
            Tag::Strikethrough => self.formatting.push("<w:strike/>"),
            Tag::CodeBlock(_) => self.formatting.push(r#"<w:rFonts w:ascii="Courier New"/>"#),
            Tag::Paragraph | Tag::HtmlBlock => self.open_paragraph(),
            Tag::BlockQuote(_)
            | Tag::FootnoteDefinition(_)
            | Tag::DefinitionList
            | Tag::DefinitionListTitle
            | Tag::DefinitionListDefinition
            | Tag::Superscript
            | Tag::Subscript
            | Tag::Link { .. }
            | Tag::Image { .. }
            | Tag::MetadataBlock(_) => {}
        }
    }

    fn end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Strong | TagEnd::Emphasis | TagEnd::Strikethrough | TagEnd::CodeBlock => {
                self.formatting.pop();
                if tag == TagEnd::CodeBlock {
                    self.close_paragraph();
                }
            }
            TagEnd::List(_) => {
                self.lists.pop();
            }
            TagEnd::TableCell => {
                self.close_paragraph();
                self.xml.push_str("</w:tc>");
            }
            TagEnd::TableRow | TagEnd::TableHead => self.xml.push_str("</w:tr>"),
            TagEnd::Table => self.xml.push_str("</w:tbl>"),
            TagEnd::Paragraph
            | TagEnd::Heading(_)
            | TagEnd::Item
            | TagEnd::HtmlBlock
            | TagEnd::BlockQuote(_) => self.close_paragraph(),
            TagEnd::FootnoteDefinition
            | TagEnd::DefinitionList
            | TagEnd::DefinitionListTitle
            | TagEnd::DefinitionListDefinition
            | TagEnd::Superscript
            | TagEnd::Subscript
            | TagEnd::Link
            | TagEnd::Image
            | TagEnd::MetadataBlock(_) => {}
        }
    }

    fn text(&mut self, value: &str) {
        self.open_paragraph();
        self.xml.push_str("<w:r>");
        if !self.formatting.is_empty() {
            self.xml.push_str("<w:rPr>");
            for property in &self.formatting {
                self.xml.push_str(property);
            }
            self.xml.push_str("</w:rPr>");
        }
        self.xml.push_str(r#"<w:t xml:space="preserve">"#);
        for c in value.chars() {
            match c {
                '&' => self.xml.push_str("&amp;"),
                '<' => self.xml.push_str("&lt;"),
                '>' => self.xml.push_str("&gt;"),
                '\n' => self
                    .xml
                    .push_str(r#"</w:t><w:br/><w:t xml:space="preserve">"#),
                '\t' | '\r' => self.xml.push(c),
                '\u{0}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => self.xml.push('\u{fffd}'),
                other => self.xml.push(other),
            }
        }
        self.xml.push_str("</w:t></w:r>");
    }
}
