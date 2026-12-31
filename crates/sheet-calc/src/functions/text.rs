use super::Answer;
use crate::Result;
use crate::Value;
use crate::Value::Bool;
use crate::Value::Number;
use crate::Value::Text;
use std::fmt::Write;

// Formatting uses fixed digits of the binary value. ROUND operates on the
// shortest round-tripping decimal instead. Keep those tie rules distinct.
fn fixed(n: f64, places: usize, grouped: bool) -> String {
    let mut buffer = ryu_js::Buffer::new();
    let digits = buffer.format_to_fixed(n.abs(), places as u8);
    if !grouped || digits.contains('e') {
        return digits.to_owned();
    }
    let point = digits.find('.').unwrap_or(digits.len());
    let mut output = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && i < point && (point - i).is_multiple_of(3) {
            output.push(',');
        }
        output.push(c);
    }
    output
}

fn formatted(value: &Value, pattern: &Value) -> Option<String> {
    let Text(pattern) = pattern else {
        return None;
    };
    let mut n = value.number().ok()?;
    let percent = pattern.ends_with('%');
    let mask = pattern.strip_prefix('$').unwrap_or(pattern);
    let mask = mask.strip_suffix('%').unwrap_or(mask);
    let (integer, fraction) = mask.split_once('.').unwrap_or((mask, ""));
    if integer.is_empty()
        || !integer.bytes().all(|b| matches!(b, b'0' | b'#' | b','))
        || !fraction.bytes().all(|b| b == b'0')
    {
        return None;
    }
    if percent {
        n *= 100.;
    }
    let mut places = 0;
    if let Some((_, fraction)) = pattern.split_once('.') {
        places = fraction.split('.').next()?.matches('0').count();
        if places == 0 || places > 15 {
            return None;
        }
    }
    if !n.is_finite() || n.abs() >= 1e21 {
        return None;
    }
    let mut result = String::new();
    if n < 0. {
        result.push('-');
    }
    if pattern.starts_with('$') {
        result.push('$');
    }
    result.push_str(&fixed(n, places, pattern.contains(',')));
    if percent {
        result.push('%');
    }
    Some(result)
}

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

fn money(n: f64, args: &[Value], currency: bool) -> Result<String> {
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
    let text = fixed(magnitude, places as usize, grouped);
    Ok(match (currency, n < 0.) {
        (true, true) => format!("(${text})"),
        (true, false) => format!("${text}"),
        (false, true) => format!("-{text}"),
        _ => text,
    })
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
        "FIXED" | "DOLLAR" => {
            return money(first.number()?, args, name == "DOLLAR").map(|s| Text(s.into()));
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

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    match name {
        "TEXT" => formatted(&args[0], &args[1]).map(|s| Ok(Text(s.into()))),
        "VALUE" => {
            let raw = args[0].text();
            let s = raw.trim();
            let n = s.strip_suffix('%').unwrap_or(s).parse::<f64>().ok()?;
            Some(Ok(Number(if s.ends_with('%') { n / 100. } else { n })))
        }
        _ => Some(transform(name, args)),
    }
}
