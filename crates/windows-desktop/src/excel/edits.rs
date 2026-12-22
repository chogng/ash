use super::Area;
use super::Object;
use super::Tool;
use super::point;
use crate::automation::missing;
use crate::document::color;
use crate::document::integer;
use anyhow::Context;
use anyhow::Result;
use anyhow::bail;
use anyhow::ensure;
use regex::Regex;
use serde_json::Value;
use std::sync::LazyLock;
use windows::Win32::System::Variant::VARIANT;

// Repeat the formula boundary in the native worker. Only built-in aggregates,
// decimal numbers and local A1 references can participate in arithmetic.
pub(super) fn formula(s: &str) -> bool {
    static TOKEN: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"(?:SUM|COUNT|ROUND|AVERAGE|MIN|MAX)\(|[A-Z]{1,3}[1-9][0-9]{0,6}|[0-9]+(?:\.[0-9]+)?|[()+*/^,:%-]"
    ).unwrap()
    });
    if s.len() > 512 || !s.starts_with('=') {
        return false;
    }
    let mut pos = 1;
    let mut groups = vec![];
    let mut operand = true;
    let mut reference = false;
    let mut range = false;
    for item in TOKEN.find_iter(&s[1..]) {
        if item.start() + 1 != pos {
            return false;
        }
        pos = item.end() + 1;
        let token = item.as_str();
        if range && point(token).is_none() {
            return false;
        }
        let mut next_range = false;
        match token {
            "+" | "-" => {
                operand = true;
            }
            "*" | "/" | "^" if !operand => operand = true,
            ":" if reference => {
                operand = true;
                next_range = true;
            }
            "%" if !operand => (),
            "," if !operand => {
                let Some((name, n)) = groups.last_mut() else {
                    return false;
                };
                if *name == "(" {
                    return false;
                }
                *n += 1;
                operand = true;
            }
            ")" if !operand => {
                let Some((name, n)) = groups.pop() else {
                    return false;
                };
                if name == "ROUND(" && n != 2 {
                    return false;
                }
            }
            t if operand && t.ends_with('(') => groups.push((t, 1)),
            t if operand && (t.as_bytes()[0].is_ascii_digit() || point(t).is_some()) => {
                operand = false
            }
            _ => return false,
        }
        reference = !range && point(token).is_some();
        range = next_range;
    }
    pos == s.len() && !operand && groups.is_empty()
}

fn grid(value: &Value, area: Area, formulas: bool) -> Result<Vec<VARIANT>> {
    let rows = value.as_array().context("expected grid")?;
    ensure!(rows.len() == area.rows as usize, "wrong height");
    let mut data = vec![];
    for row in rows {
        let row = row.as_array().context("invalid row")?;
        ensure!(row.len() == area.columns as usize, "wrong width");
        for cell in row {
            let variant = match cell {
                Value::String(s) if formulas && formula(s) => s.as_str().into(),
                Value::String(s)
                    if !formulas
                        && !s.is_empty()
                        && s.encode_utf16().count() <= 4096
                        && !s.chars().any(|c| c.is_control() && c != '\n') =>
                {
                    format!("'{s}").as_str().into()
                }
                Value::Bool(b) if !formulas => (*b).into(),
                Value::Number(n) if !formulas => n
                    .as_f64()
                    .filter(|v| v.abs() <= 1e307)
                    .context("invalid number")?
                    .into(),
                Value::Null if !formulas => VARIANT::default(),
                _ => bail!("invalid cell"),
            };
            data.push(variant);
        }
    }
    Ok(data)
}

fn alignment(value: &Value, vertical: bool) -> Result<i32> {
    Ok(match (value.as_str(), vertical) {
        (Some("center"), _) => -4108,
        (Some("left"), false) => -4131,
        (Some("right"), false) => -4152,
        (Some("top"), true) => -4160,
        (Some("bottom"), true) => -4107,
        _ => bail!("invalid alignment"),
    })
}

fn format_range(target: &Object, args: &Value) -> Result<()> {
    let font = target.object("Font")?;
    for (key, member) in [("bold", "Bold"), ("italic", "Italic")] {
        if let Some(v) = args.get(key) {
            font.set(member, v.as_bool().context("invalid flag")?)?;
        }
    }
    if let Some(v) = args.get("color") {
        font.set("Color", color(v)?)?;
    }
    if let Some(v) = args.get("size") {
        font.set("Size", integer(v, 1, 400)? as f64)?;
    }
    if let Some(v) = args.get("fill") {
        target.object("Interior")?.set("Color", color(v)?)?;
    }
    if let Some(v) = args.get("wrap") {
        target.set("WrapText", v.as_bool().context("invalid flag")?)?;
    }
    if let Some(v) = args.get("align") {
        target.set("HorizontalAlignment", alignment(v, false)?)?;
    }
    if let Some(v) = args.get("numberFormat") {
        let format = v.as_str().context("invalid format")?;
        ensure!(
            matches!(
                format,
                "0" | "0.00" | "#,##0" | "#,##0.00" | "0%" | "0.00%" | "yyyy-mm-dd"
            ),
            "invalid format"
        );
        target.set("NumberFormat", format)?;
    }
    Ok(())
}

fn hidden(target: &Object, axis: &'static str, entire: &'static str) -> Result<bool> {
    let items = target.object(axis)?;
    for i in 1..=items.int("Count")? {
        if items.item(i)?.object(entire)?.flag("Hidden")? {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn apply(
    tool: Tool<'_>,
    area: Area,
    target: &Object,
    sheet: &Object,
) -> Result<&'static str> {
    let args = tool.arguments;
    match tool.name {
        "set_values" | "set_formula" | "set_formulas" => {
            let formulas = tool.name != "set_values";
            if formulas
                && (target.string("NumberFormat")?.is_empty()
                    || target.string("NumberFormat")? == "@")
            {
                return Ok("protected");
            }
            let single;
            let data = match tool.name {
                "set_formula" => {
                    single = serde_json::json!([[args["formula"]]]);
                    &single
                }
                "set_formulas" => &args["formulas"],
                _ => &args["values"],
            };
            let Ok(values) = grid(data, area, formulas) else {
                return Ok("invalid");
            };
            for (i, value) in values.into_iter().enumerate() {
                let i = i as i32;
                let cell = target.invoke_object(
                    "Item",
                    vec![(1 + i / area.columns).into(), (1 + i % area.columns).into()],
                )?;
                if value.is_empty() {
                    cell.call("ClearContents", vec![])?;
                } else {
                    cell.set(if formulas { "Formula" } else { "Value2" }, value)?;
                }
            }
        }
        "clear_range" => {
            target.call("ClearContents", vec![])?;
        }
        "format_range" => format_range(target, args)?,
        "clear_fill" => target.object("Interior")?.set("Pattern", -4142)?,
        "set_text_rotation" => target.set("Orientation", integer(&args["degrees"], -90, 90)?)?,
        "set_vertical_alignment" => {
            target.set("VerticalAlignment", alignment(&args["align"], true)?)?
        }
        "set_borders" => {
            let grid = match args["style"].as_str() {
                Some("outline") => false,
                Some("grid") => true,
                _ => return Ok("invalid"),
            };
            let rgb = color(&args["color"])?;
            let borders = target.object("Borders")?;
            for edge in 7..=12 {
                if edge == 11 && (!grid || area.columns < 2)
                    || edge == 12 && (!grid || area.rows < 2)
                {
                    continue;
                }
                let border = borders.item(edge)?;
                border.set("LineStyle", 1)?;
                border.set("Weight", 2)?;
                border.set("Color", rgb)?;
            }
        }
        "set_column_width" | "auto_fit_columns" => {
            if hidden(target, "Columns", "EntireColumn")? {
                return Ok("protected");
            }
            if tool.name == "set_column_width" {
                ensure!(area.rows == 1, "expected single row");
                target.set("ColumnWidth", integer(&args["width"], 1, 255)? as f64)?;
            } else {
                target.object("Columns")?.call("AutoFit", vec![])?;
            }
        }
        "set_row_height" | "auto_fit_rows" => {
            if hidden(target, "Rows", "EntireRow")? {
                return Ok("protected");
            }
            if tool.name == "set_row_height" {
                ensure!(area.columns == 1, "expected single column");
                target.set("RowHeight", integer(&args["height"], 1, 409)? as f64)?;
            } else {
                target.object("Rows")?.call("AutoFit", vec![])?;
            }
        }
        "sort_range" => {
            if sheet.flag("FilterMode")?
                || hidden(target, "Rows", "EntireRow")?
                || hidden(target, "Columns", "EntireColumn")?
            {
                return Ok("protected");
            }
            let column = integer(&args["column"], 1, area.columns)?;
            let header = args["header"].as_bool().context("missing header")?;
            ensure!(area.rows >= 2 + i32::from(header), "too few rows");
            let order = match args["order"].as_str() {
                Some("ascending") => 1,
                Some("descending") => 2,
                _ => return Ok("invalid"),
            };
            let key = target
                .invoke_object("Item", vec![(1 + i32::from(header)).into(), column.into()])?;
            target.call(
                "Sort",
                vec![
                    key.variant(),
                    order.into(),
                    missing(),
                    missing(),
                    missing(),
                    missing(),
                    missing(),
                    (if header { 1 } else { 2 }).into(),
                    missing(),
                    false.into(),
                    1.into(),
                ],
            )?;
        }
        _ => return Ok("invalid"),
    }
    Ok("applied")
}
