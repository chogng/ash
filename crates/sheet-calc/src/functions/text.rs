use super::Answer;
use crate::Result;
use crate::Value;
use crate::Value::Bool;
use crate::Value::Number;
use crate::Value::Text;
use std::fmt::Write;

const VALUE: &str = "#VALUE!";
const NUM: &str = "#NUM!";
const MAX: usize = 32767;

fn join(parts: &[Value], separator: &str, skip: bool) -> Result<String> {
    let mut out = String::new();
    let mut length = 0;
    let mut seen = false;
    let size = separator.encode_utf16().count();
    for value in parts.iter().flat_map(Value::cells) {
        if skip && value.blank() {
            continue;
        }
        let s = match value {
            Bool(b) => {
                if *b {
                    "TRUE".to_owned()
                } else {
                    "FALSE".to_owned()
                }
            }
            _ => value.text(),
        };
        length += s.encode_utf16().count() + if seen { size } else { 0 };
        if length > MAX {
            return Err(VALUE.into());
        }
        if seen {
            out.push_str(separator);
        }
        out.push_str(&s);
        seen = true;
    }
    Ok(out)
}

fn substitute(input: &str, args: &[Value]) -> Result<String> {
    let from = args[1].text();
    let to = args[2].text();
    let instance = args.get(3).map(Value::number).transpose()?;
    if from.is_empty() || instance.is_some_and(|n| n < 1.) {
        return Err(VALUE.into());
    }
    let mut output = String::new();
    let mut cursor = 0;
    let size = to.encode_utf16().count() as i64 - from.encode_utf16().count() as i64;
    let mut length = input.encode_utf16().count() as i64;
    for (i, (index, _)) in input.match_indices(&from).enumerate() {
        if instance.is_some_and(|n| n as usize != i + 1) {
            continue;
        }
        length += size;
        if length > MAX as i64 {
            return Err(VALUE.into());
        }
        output.push_str(&input[cursor..index]);
        output.push_str(&to);
        cursor = index + from.len();
        if instance.is_some() {
            break;
        }
    }
    output.push_str(&input[cursor..]);
    Ok(output)
}

fn find(args: &[Value], ignore_case: bool) -> Result<f64> {
    let normalize = |v: &Value| {
        if ignore_case {
            v.text().to_lowercase()
        } else {
            v.text()
        }
    };
    let (needle, text) = (normalize(&args[0]), normalize(&args[1]));
    let start = args.get(2).map(Value::number).transpose()?.unwrap_or(1.);
    if start < 1. {
        return Err(VALUE.into());
    }
    let start = start as usize - 1;
    let mut units = 0;
    let mut begin = 0;
    for c in text.chars() {
        if units >= start {
            break;
        }
        units += c.len_utf16();
        begin += c.len_utf8();
    }
    if units < start {
        return Err(VALUE.into());
    }
    let offset = text[begin..].find(&needle).ok_or(VALUE)?;
    Ok((units + text[begin..begin + offset].encode_utf16().count() + 1) as f64)
}

pub(super) fn money(n: f64, args: &[Value], currency: Option<&str>) -> Result<String> {
    let places = args
        .get(1)
        .map(Value::number)
        .transpose()?
        .unwrap_or(2.)
        .trunc();
    if places.abs() > 100. {
        return Err(NUM.into());
    }
    let grouped = args.get(2).map(Value::number).transpose()?.unwrap_or(0.) == 0.;
    let magnitude = if places < 0. {
        super::round("ROUND", n.abs(), places).ok_or(NUM)?
    } else {
        n.abs()
    };
    let text = super::formats::fixed(magnitude, places as usize, grouped, "");
    let Some(layout) = currency else {
        return Ok(if n < 0. { format!("-{text}") } else { text });
    };
    let mut parts = layout.split(';');
    let positive = parts.next().ok_or(VALUE)?;
    let negative = parts.next().ok_or(VALUE)?;
    let decimal = parts.next().ok_or(VALUE)?;
    let group = parts.next().ok_or(VALUE)?;
    let mut localized = String::new();
    for c in text.chars() {
        match c {
            '.' => localized.push_str(decimal),
            ',' => localized.push_str(group),
            _ => localized.push(c),
        }
    }
    Ok(if n < 0. { negative } else { positive }.replace('#', &localized))
}

fn parse_number(s: &str, args: &[Value]) -> Result<f64> {
    let symbol = |i, default| {
        args.get(i)
            .map(Value::text)
            .map(|s| s.chars().next())
            .unwrap_or(Some(default))
            .ok_or(VALUE)
    };
    let decimal = symbol(1, '.')?;
    let group = symbol(2, ',')?;
    let s = s.split_whitespace().collect::<String>();
    let raw = s.trim_end_matches('%');
    let mut digits = String::new();
    let mut fraction = false;
    for ch in raw.chars() {
        if ch == decimal && !fraction {
            fraction = true;
            digits.push('.');
        } else if ch != group || fraction {
            digits.push(ch);
        }
    }
    if digits.is_empty() {
        return Ok(0.);
    }
    let result = digits
        .parse::<f64>()
        .ok()
        .filter(|n| n.is_finite())
        .ok_or(VALUE)?;
    Ok(result / 100f64.powi((s.len() - raw.len()).min(155) as i32))
}

fn transform(name: &str, args: &[Value]) -> Result<Value> {
    let first = &args[0];
    match name {
        "TEXTJOIN" => {
            return join(&args[2..], &first.text(), args[1].truth()?).map(|s| Text(s.into()));
        }
        "JOIN" => return join(&args[1..], &first.text(), false).map(|s| Text(s.into())),
        "CONCAT" | "CONCATENATE" => return join(args, "", false).map(|s| Text(s.into())),
        "T" => {
            return Ok(if matches!(first, Text(_)) {
                first.clone()
            } else {
                Text("".into())
            });
        }
        "FIND" | "SEARCH" => return find(args, name == "SEARCH").map(Number),
        "FIXED" => {
            return money(first.number()?, args, None).map(|s| Text(s.into()));
        }
        _ => {}
    }
    let s = first.text();
    let result = match name {
        "CHAR" | "UNICHAR" => {
            let n = first.number()?;
            if !(1.0..=if name == "CHAR" { 255. } else { 1114111. }).contains(&n) {
                return Err(VALUE.into());
            }
            char::from_u32(n as u32).ok_or(VALUE)?.to_string()
        }
        "CODE" => return Ok(Number(f64::from(s.encode_utf16().next().ok_or(VALUE)?))),
        "UNICODE" => return Ok(Number(f64::from(s.chars().next().ok_or(VALUE)? as u32))),
        "CLEAN" => s.chars().filter(|&c| c >= ' ').collect(),
        "EXACT" => return Ok(Bool(s == args[1].text())),
        "LEN" => return Ok(Number(s.encode_utf16().count() as f64)),
        "UPPER" => s.to_uppercase(),
        "LOWER" => s.to_lowercase(),
        "TRIM" => s
            .split(|c: char| c.is_whitespace() && c != '\u{85}' || c == '\u{feff}')
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
        "PROPER" => {
            let mut word = false;
            let mut result = String::new();
            for c in s.to_lowercase().chars() {
                if word {
                    result.push(c);
                } else {
                    result.extend(c.to_uppercase());
                }
                word = c.is_alphabetic();
            }
            result
        }
        "REPLACE" | "MID" | "LEFT" | "RIGHT" => {
            let arg = args.get(1).map(Value::number).transpose()?.unwrap_or(1.);
            if arg < 0. {
                return Err(VALUE.into());
            }
            let width = arg as usize;
            let units = s.encode_utf16().collect::<Vec<_>>();
            let len = units.len();
            let (start, end) = match name {
                "LEFT" => (0, width.min(len)),
                "RIGHT" => (len.saturating_sub(width), len),
                _ => {
                    let count = args[2].number()?;
                    if width == 0 || count < 0. {
                        return Err(VALUE.into());
                    }
                    let start = (width - 1).min(len);
                    (start, start.saturating_add(count as usize).min(len))
                }
            };
            if name == "REPLACE" {
                let replacement = args[3].text();
                if len - (end - start) + replacement.encode_utf16().count() > MAX {
                    return Err(VALUE.into());
                }
                String::from_utf16_lossy(&units[..start])
                    + &replacement
                    + &String::from_utf16_lossy(&units[end..])
            } else {
                String::from_utf16_lossy(&units[start..end])
            }
        }
        "REPT" => {
            let count = args[1].number()?;
            if count.abs() > MAX as f64 / s.encode_utf16().count().max(1) as f64 {
                return Err(NUM.into());
            }
            if count < 0. {
                return Err(VALUE.into());
            }
            s.repeat(count as usize)
        }
        "SUBSTITUTE" => substitute(&s, args)?,
        "NUMBERVALUE" => return parse_number(&s, args).map(Number),
        "ENCODEURL" => {
            let mut result = String::new();
            for byte in s.bytes() {
                if byte.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&byte) {
                    result.push(char::from(byte));
                } else {
                    let _ = write!(&mut result, "%{byte:02X}");
                }
            }
            result
        }
        _ => return Err(VALUE.into()),
    };
    Ok(Text(result.into()))
}

fn parse_value(raw: &str) -> Option<f64> {
    let s = raw.trim();
    let (s, scale) = match s.strip_suffix('%') {
        Some(s) => (s.trim_end(), 100.),
        None => (s, 1.),
    };
    if let Ok(n) = s.parse::<f64>() {
        return n.is_finite().then_some(n / scale);
    }
    let (s, sign) = if let Some(inner) = s.strip_prefix('(').and_then(|v| v.strip_suffix(')')) {
        (inner.trim(), -1.)
    } else if let Some(inner) = s.strip_prefix('-') {
        (inner.trim_start(), -1.)
    } else {
        (s, 1.)
    };
    if s.starts_with(['-', '+']) {
        return None;
    }
    let currency = ['$', '€', '£', '¥', '₹', '₩'];
    let amount = s
        .strip_prefix(currency)
        .or_else(|| s.strip_suffix(currency))
        .unwrap_or(s)
        .trim();
    let integer = amount.split(['.', 'e', 'E']).next()?;
    if sign < 0. && amount.starts_with(['-', '+']) {
        return None;
    }
    if integer.contains(',') {
        let mut groups = integer.split(',');
        if (1..=3).contains(&groups.next()?.len())
            && groups.all(|g| g.len() == 3 && g.bytes().all(|b| b.is_ascii_digit()))
            && !amount[integer.len()..].contains(',')
        {
            return amount
                .replace(',', "")
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .map(|n| sign * n / scale);
        }
    }
    if let Ok(n) = amount.parse::<f64>() {
        return n.is_finite().then_some(sign * n / scale);
    }
    if let Some((whole, fraction)) = amount.split_once(' ')
        && let Some((num, den)) = fraction.trim().split_once('/')
        && let (Ok(whole), Ok(num), Ok(den)) =
            (whole.parse::<u32>(), num.parse::<u32>(), den.parse::<u32>())
    {
        return (den != 0)
            .then(|| sign * (f64::from(whole) + f64::from(num) / f64::from(den)) / scale);
    }
    super::dates::parse_serial(raw, false, "")
}

fn formatted(value: &Value, mask: &Value) -> Result<Value> {
    let n = match value {
        Text(s) if s.trim().is_empty() => 0.,
        Text(s) => parse_value(s).ok_or(VALUE)?,
        _ => value.number()?,
    };
    let owned;
    let code = match mask {
        Text(s) => s.as_ref(),
        _ => {
            owned = mask.text();
            &owned
        }
    };
    if code.is_empty() {
        return Ok(Text("".into()));
    }
    super::formats::number(code, n, "", "")
        .map(|s| Text(s.into()))
        .ok_or_else(|| VALUE.into())
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    Some(match name {
        "TEXT" => formatted(&args[0], &args[1]),
        "VALUE" => match &args[0] {
            Text(s) => parse_value(s).map(Number).ok_or_else(|| VALUE.into()),
            Number(n) => Ok(Number(*n)),
            _ => Err(VALUE.into()),
        },
        _ => transform(name, args),
    })
}
