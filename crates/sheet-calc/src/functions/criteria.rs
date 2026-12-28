use super::Answer;
use super::Arg;
use crate::Value;
use crate::Value::Array;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;
use std::cmp::Ordering;

enum Condition {
    All,
    Never,
    Null(bool),
    Compare(String, Value),
}

fn decimal(text: &str) -> bool {
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    match text.split_once('.') {
        Some((a, b)) => digits(a) && digits(b),
        None => digits(text),
    }
}

fn number(value: &Value) -> Option<f64> {
    match value {
        Text(t) if t.trim().is_empty() => Some(0.),
        Text(t)
            if matches!(
                t.trim_start().as_bytes(),
                [b'0', b'x' | b'X' | b'b' | b'B' | b'o' | b'O', ..]
            ) =>
        {
            None
        }
        Text(t) => Some(t.trim().parse().unwrap_or(f64::NAN)),
        _ => value.number().ok(),
    }
}

impl Condition {
    // Parse each criterion once. The catalog treats plain unsigned decimals
    // as numbers and compares other strings case-sensitively.
    fn parse(input: &Value) -> Option<Self> {
        if matches!(input, Array(_)) {
            return None;
        }
        if matches!(input, Empty) {
            return Some(Self::Compare("=".into(), Text("null".into())));
        }
        if let Number(n) = input
            && *n >= 0.
            && (*n == 0. || (1e-6..1e21).contains(n))
        {
            return Some(Self::Compare("=".into(), input.clone()));
        }
        let raw = input.text();
        if raw == "*" {
            return Some(Self::All);
        }
        let cut = raw
            .bytes()
            .take_while(|b| matches!(b, b'<' | b'>' | b'='))
            .count();
        let (symbol, text) = raw.split_at(cut);
        if text.is_empty() {
            return match symbol {
                "=" => Some(Self::Null(true)),
                "<>" => Some(Self::Null(false)),
                "" | "<" | ">" | ">=" | "<=" => Some(Self::Never),
                _ => None,
            };
        }
        let op = match symbol {
            "" => "=",
            "<" | ">" | "=" | "<=" | ">=" | "<>" => symbol,
            _ => return None,
        };
        let value = if decimal(text) {
            Number(text.parse().ok()?)
        } else {
            Text(text.into())
        };
        Some(Self::Compare(op.to_owned(), value))
    }

    fn matches(&self, left: &Value) -> Option<bool> {
        let (op, right) = match self {
            Self::All => return Some(true),
            Self::Never => return Some(false),
            Self::Null(want) => return Some(matches!(left, Empty) == *want),
            Self::Compare(op, right) => (op, right),
        };
        let equal = op == "=" || op == "<>";
        let order = match (left, right) {
            (Text(a), Text(b)) => Some(a.encode_utf16().cmp(b.encode_utf16())),
            (Empty, _) if equal => None,
            _ => number(left)?.partial_cmp(&number(right)?),
        };
        Some(match op.as_str() {
            "=" => order == Some(Ordering::Equal),
            "<>" => order != Some(Ordering::Equal),
            "<" => order == Some(Ordering::Less),
            ">" => order == Some(Ordering::Greater),
            "<=" => order.is_some_and(Ordering::is_le),
            ">=" => order.is_some_and(Ordering::is_ge),
            _ => unreachable!(),
        })
    }
}

fn numeric_count(range: &Arg, op: &str, n: f64) -> Option<usize> {
    if let Some((first, end)) = range.bounds(n) {
        return Some(match op {
            "=" => end - first,
            "<>" => range.len() - (end - first),
            "<" => first,
            ">" => range.len() - end,
            "<=" => end,
            ">=" => range.len() - first,
            _ => unreachable!(),
        });
    }
    // For unsorted thresholds a single pass needs no temporary row set.
    let values = range.numbers()?;
    Some(match op {
        "<" => values.filter(|x| *x < n).count(),
        ">" => values.filter(|x| *x > n).count(),
        "<=" => values.filter(|x| *x <= n).count(),
        ">=" => values.filter(|x| *x >= n).count(),
        _ => return None,
    })
}

pub(super) fn evaluate(name: &str, args: &[Arg]) -> Answer {
    if name == "SUMIF" && matches!(args[1].scalar(), Some(Empty)) {
        return Some(Ok(Number(0.)));
    }
    let count = name.starts_with("COUNT");
    let average = name.starts_with("AVERAGE");
    let plural = name.ends_with('S');
    let pairs = if !plural {
        &args[..2]
    } else if count {
        args
    } else {
        &args[1..]
    };
    let (pairs, remainder) = pairs.as_chunks::<2>();
    if !remainder.is_empty() {
        return None;
    }
    let length = args[0].len();
    let mut tests = Vec::with_capacity(pairs.len());
    for pair in pairs {
        if pair[0].len() != length {
            return None;
        }
        tests.push((&pair[0], Condition::parse(pair[1].scalar()?)?));
    }
    let amounts = if !plural && !count && args.len() > 2 {
        if let Some(value) = args[2].scalar()
            && !value.truth().ok()?
        {
            return None;
        }
        if name == "SUMIF" && matches!(tests[0].1, Condition::All) {
            &args[0]
        } else {
            &args[2]
        }
    } else {
        &args[0]
    };
    if amounts.len() != length {
        return None;
    }
    if count
        && let [(range, Condition::Compare(op, Number(n)))] = tests.as_slice()
        && let Some(matches) = numeric_count(range, op, *n)
    {
        return Some(Ok(Number(matches as f64)));
    }
    // The ordinary loop checks amounts before filtering. Skip rows only if
    // they cannot trigger a coercion fallback, even for unmatched amounts.
    let mut candidates = None;
    if count || amounts.numeric() {
        for (range, condition) in &tests {
            if let Condition::Compare(op, key) = condition
                && op == "="
                && (range.numeric() && matches!(key, Number(_))
                    || range.text() && matches!(key, Text(_)))
            {
                candidates = range.candidates(key, false);
                break;
            }
            if !range.numeric() || matches!(condition, Condition::Compare(_, Text(_))) {
                break;
            }
        }
    }
    let mut total = 0.;
    let mut matched = 0;
    'row: for offset in 0..candidates.map_or(length, <[_]>::len) {
        let i = candidates.map_or(offset, |rows| rows[offset] as usize);
        let amount = if count {
            0.
        } else {
            match amounts.at(i) {
                Number(n) => *n,
                Empty if name == "AVERAGEIF" => return None,
                Text(_) if name == "SUMIF" => return None,
                value if name == "SUMIFS" => value.number().unwrap_or(0.),
                value => value.number().ok()?,
            }
        };
        for (range, condition) in &tests {
            if !condition.matches(range.at(i))? {
                continue 'row;
            }
        }
        matched += 1;
        total += amount;
    }
    Some(Ok(Number(if count {
        f64::from(matched)
    } else if average && (matched > 0 || !plural) {
        total / f64::from(matched)
    } else {
        total
    })))
}
