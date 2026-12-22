//! Operate on an explicit rectangle in one named, visible worksheet.
use super::automation::Object;
use super::document::OfficeDocument;
use super::document::Snapshot;
use super::document::Tool;
use anyhow::Context;
use anyhow::Result;
use anyhow::bail;
use anyhow::ensure;
use serde_json::Value;
use serde_json::json;
use sha2::Digest;
use sha2::Sha256;
use windows::Win32::System::Variant as vt;
use windows::core::BSTR;

mod edits;

#[derive(Default)]
pub(super) struct Excel {
    view: Option<View>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
struct Area {
    row: i32,
    column: i32,
    rows: i32,
    columns: i32,
}

fn point(s: &str) -> Option<(i32, i32)> {
    let n = s.bytes().take_while(u8::is_ascii_uppercase).count();
    let (letters, digits) = s.split_at(n);
    if !(1..=3).contains(&n)
        || digits.starts_with('0')
        || !digits.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let row = digits.parse::<i32>().ok()?;
    let column = letters
        .bytes()
        .fold(0, |sum, b| sum * 26 + i32::from(b - b'A') + 1);
    (row <= 1048576 && column <= 16384).then_some((row, column))
}

fn address(row: i32, mut column: i32) -> String {
    let mut text = String::new();
    while column > 0 {
        column -= 1;
        text.insert(0, char::from(b'A' + (column % 26) as u8));
        column /= 26;
    }
    format!("{text}{row}")
}

impl Area {
    fn parse(s: &str) -> Option<Self> {
        let (from, to) = s.split_once(':').unwrap_or((s, s));
        let (row, column) = point(from)?;
        let (bottom, right) = point(to)?;
        let rows = bottom - row + 1;
        let columns = right - column + 1;
        (rows > 0 && columns > 0 && rows.checked_mul(columns)? <= 1024).then_some(Self {
            row,
            column,
            rows,
            columns,
        })
    }

    fn contains(self, other: Self) -> bool {
        self.row <= other.row
            && self.column <= other.column
            && other.row + other.rows <= self.row + self.rows
            && other.column + other.columns <= self.column + self.columns
    }

    fn name(self) -> String {
        let from = address(self.row, self.column);
        if self.rows == 1 && self.columns == 1 {
            return from;
        }
        format!(
            "{}:{}",
            from,
            address(self.row + self.rows - 1, self.column + self.columns - 1)
        )
    }

    fn range(self, sheet: &Object) -> Result<Object> {
        let range = sheet.invoke_object("Range", vec![self.name().as_str().into()])?;
        ensure!(
            range.int("Row")? == self.row
                && range.int("Column")? == self.column
                && range.count("Rows")? == self.rows
                && range.count("Columns")? == self.columns,
            "range changed"
        );
        Ok(range)
    }
}

#[derive(Clone)]
pub(super) struct View {
    sheet: Object,
    name: String,
    area: Area,
}

fn visible_sheets(book: &Object) -> Result<Vec<(String, Object)>> {
    let sheets = book.object("Worksheets")?;
    let count = sheets.int("Count")?;
    ensure!((1..=512).contains(&count), "invalid worksheet count");
    let mut result = vec![];
    for i in 1..=count {
        let sheet = sheets.item(i)?;
        if sheet.int("Visible")? == -1 {
            result.push((sheet.string("Name")?, sheet));
        }
    }
    Ok(result)
}

fn cell_value(cell: &Object) -> Result<Value> {
    let value = cell.get("Value2")?;
    Ok(match value.vt() {
        vt::VT_EMPTY => Value::Null,
        vt::VT_BOOL => json!(bool::try_from(&value)?),
        vt::VT_R8 | vt::VT_I4 => json!(f64::try_from(&value)?),
        vt::VT_BSTR => json!(String::from_utf16(&BSTR::try_from(&value)?)?),
        vt::VT_ERROR => json!(cell.string("Text")?),
        _ => bail!("unsupported cell"),
    })
}

impl OfficeDocument for Excel {
    const COLLECTION: &'static str = "Workbooks";
    const READS: &'static [&'static str] = &["read_range"];
    type Content = View;

    fn content(&self, book: &Object, tool: Tool<'_>) -> Result<Option<View>> {
        if tool.name != "read_range" {
            let view = self.view.clone().context("read required")?;
            ensure!(
                view.sheet.string("Name")? == view.name && view.sheet.int("Visible")? == -1,
                "sheet changed"
            );
            return Ok(Some(view));
        }
        let args = tool.arguments;
        let (name, sheet) = visible_sheets(book)?
            .into_iter()
            .find(|(name, _)| args.get("sheet").is_none_or(|v| v == name))
            .context("missing worksheet")?;
        let range = match args.get("range") {
            None => "A1:H16",
            Some(value) => value.as_str().context("invalid range")?,
        };
        let area = Area::parse(range).context("invalid range")?;
        Ok(Some(View { sheet, name, area }))
    }

    fn read(&mut self, book: &Object, _tool: Tool<'_>, view: View) -> Result<Snapshot> {
        let stamp = self.stamp(book, &view)?;
        let area = view.area;
        let range = area.range(&view.sheet)?;
        let mut cells = vec![];
        let mut bytes = 0;
        for r in 0..area.rows {
            for c in 0..area.columns {
                let cell = range.invoke_object("Item", vec![(r + 1).into(), (c + 1).into()])?;
                let value = cell_value(&cell)?;
                let formula = cell.flag("HasFormula")?;
                if value.is_null() && !formula {
                    continue;
                }
                let mut entry = json!({"address":address(area.row+r,area.column+c),"value":value});
                if formula {
                    entry["formula"] = json!(cell.string("Formula")?);
                }
                bytes += entry.to_string().len();
                if bytes > 524288 {
                    return Ok(Snapshot::TooLarge);
                }
                cells.push(entry);
            }
        }
        let sheets: Vec<_> = visible_sheets(book)?
            .into_iter()
            .map(|(name, _)| name)
            .collect();
        let details = json!({"sheet":view.name,"range":area.name(),"worksheets":sheets,"sheetCount":book.count("Worksheets")?,
            "readOnly":book.flag("ReadOnly")?,"protected":view.sheet.flag("ProtectContents")?,
            "style":{"bold":range.object("Font")?.flag("Bold").ok(),"italic":range.object("Font")?.flag("Italic").ok(),
                "numberFormat":range.string("NumberFormat").ok(),"fillBgr":range.object("Interior")?.int("Color").ok()}});
        if self.stamp(book, &view)? != stamp {
            return Ok(Snapshot::Conflict);
        }
        let content = json!({"sheet":view.name,"range":area.name(),"cells":cells}).to_string();
        self.view = Some(view);
        Ok(Snapshot::Ready {
            stamp,
            data: json!({"kind":"text","content":content,"details":details}),
        })
    }

    fn stamp(&self, _book: &Object, view: &View) -> Result<String> {
        // xlRangeValueXMLSpreadsheet includes results, formulas and cell formats.
        let range = view.area.range(&view.sheet)?;
        let xml = BSTR::try_from(&range.call("Value", vec![11.into()])?)?;
        ensure!(xml.len() <= 2_097_152, "oversized snapshot");
        let mut hash = Sha256::new();
        hash.update(view.sheet.string("Name")?.as_bytes());
        hash.update(view.area.name().as_bytes());
        hash.update(String::from_utf16(&xml)?.as_bytes());
        Ok(format!("{:x}", hash.finalize()))
    }

    fn edit(
        &mut self,
        _app: &Object,
        book: &Object,
        tool: Tool<'_>,
        view: View,
    ) -> Result<&'static str> {
        let args = tool.arguments;
        let Some(area) = args["range"].as_str().and_then(Area::parse) else {
            return Ok("invalid");
        };
        if args["sheet"] != view.name || !view.area.contains(area) {
            return Ok("invalid");
        }
        let target = area.range(&view.sheet)?;
        if book.flag("ReadOnly")?
            || view.sheet.flag("ProtectContents")?
            || ["MergeCells", "HasArray", "HasSpill"]
                .into_iter()
                .any(|field| target.flag(field).ok() != Some(false))
        {
            return Ok("protected");
        }
        // A table can propagate changes outside the requested rectangle.
        let tables = view.sheet.object("ListObjects")?;
        for i in 1..=tables.int("Count")? {
            let table = tables.item(i)?.object("Range")?;
            let row = table.int("Row")?;
            let col = table.int("Column")?;
            if row < area.row + area.rows
                && area.row < row + table.count("Rows")?
                && col < area.column + area.columns
                && area.column < col + table.count("Columns")?
            {
                return Ok("protected");
            }
        }
        edits::apply(tool, area, &target, &view.sheet)
    }
}

#[cfg(test)]
#[path = "excel_tests.rs"]
mod tests;
