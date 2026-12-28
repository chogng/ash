use super::Answer;
use crate::Value;
use crate::Value::Number;
use crate::Value::Text;

// Fixed decimal display rounds the exact binary value, including ties away
// from zero. Work with its significand so multiplying by 10 cannot add a tie.
fn fixed(n: f64, places: usize, grouped: bool) -> String {
    let bits = n.abs().to_bits();
    let exponent = ((bits >> 52) as i32) - 1023 - 52 + places as i32;
    let significand = (1u128 << 52) | u128::from(bits & ((1u64 << 52) - 1));
    let scaled = significand * 5u128.pow(places as u32);
    let integer = if exponent >= 0 {
        scaled << exponent
    } else if exponent <= -128 {
        0
    } else {
        (scaled + (1u128 << (-exponent - 1))) >> -exponent
    };
    let digits = format!("{integer:0width$}", width = places + 1);
    let point = digits.len() - places;
    let mut output = String::new();
    for (i, digit) in digits.chars().enumerate() {
        if i == point {
            output.push('.');
        } else if grouped && i > 0 && i < point && (point - i).is_multiple_of(3) {
            output.push(',');
        }
        output.push(digit);
    }
    output
}

fn formatted(value: &Value, pattern: &Value) -> Option<String> {
    let Text(pattern) = pattern else {
        return None;
    };
    let mut n = value.number().ok()?;
    let percent = pattern.ends_with('%');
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

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let first = &args[0];
    if matches!(first, Value::Array(_)) {
        return None;
    }
    let result = if name == "TEXT" {
        formatted(first, &args[1])?
    } else {
        let s = first.text();
        match name {
            "LEN" => return Some(Ok(Number(s.encode_utf16().count() as f64))),
            "UPPER" => s.to_uppercase(),
            "LOWER" => s.to_lowercase(),
            "TRIM" => s
                .split(|c: char| c.is_whitespace() && c != '\u{85}' || c == '\u{feff}')
                .filter(|part| !part.is_empty())
                .collect::<Vec<_>>()
                .join(" "),
            "MID" | "LEFT" | "RIGHT" => {
                let arg = if args.len() == 1 {
                    1.
                } else {
                    args[1].number().ok()?
                };
                if arg.fract() != 0. || arg < 0. {
                    return None;
                }
                let width = arg as usize;
                let units = s.encode_utf16().collect::<Vec<_>>();
                let len = units.len();
                let (start, end) = match name {
                    "LEFT" => (0, width.min(len)),
                    "RIGHT" => (len.saturating_sub(width), len),
                    _ => {
                        let count = args[2].number().ok()?;
                        if width == 0 || count <= 0. || count.fract() != 0. {
                            return None;
                        }
                        let start = (width - 1).min(len);
                        (start, start.saturating_add(count as usize).min(len))
                    }
                };
                String::from_utf16(&units[start..end]).ok()?
            }
            _ => return None,
        }
    };
    Some(Ok(Text(result.into())))
}
