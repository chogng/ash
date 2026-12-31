use super::Answer;
use super::Arg;
use crate::Result;
use crate::Value;
use crate::Value::Array;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;
use std::cmp::Ordering;
use std::collections::HashMap;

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
                value => value.number().unwrap_or(0.),
            }
        };
        for (range, condition) in &tests {
            if !condition.matches(range.at(i))? {
                continue 'row;
            }
        }
        total = match name {
            "MAXIFS" if matched > 0 => f64::max(total, amount),
            "MINIFS" if matched > 0 => f64::min(total, amount),
            _ => total + amount,
        };
        matched += 1;
    }
    Some(Ok(Number(if count {
        f64::from(matched)
    } else if average && matched == 0 {
        return super::error("#DIV/0!");
    } else if average {
        total / f64::from(matched)
    } else {
        total
    })))
}

// Each row of the criteria table is an alternative. Within a row, all
// nonblank fields must match, including repeated tests on the same field.
pub(super) fn database(name: &str, args: &[Value]) -> Result<Value> {
    let [Array(table), field, Array(criteria)] = args else {
        return Err("#VALUE!".into());
    };
    if table.len().saturating_mul(args[2].len()) > 8_000_000 {
        return Err("#NUM!".into());
    }
    let mut fields = HashMap::new();
    for (i, v) in table[0].iter().enumerate() {
        fields.entry(v.text().to_uppercase()).or_insert(i);
    }
    let column = |v: &Value| {
        fields
            .get(&v.text().to_uppercase())
            .copied()
            .ok_or("#VALUE!")
    };
    let output = if let Number(n) = field {
        if n.fract() != 0. || *n < 1. || *n > table[0].len() as f64 {
            return Err("#VALUE!".into());
        }
        *n as usize - 1
    } else {
        column(field)?
    };
    let columns = criteria[0]
        .iter()
        .map(column)
        .collect::<std::result::Result<Vec<_>, _>>()?;
    let mut alternatives = Vec::new();
    for row in &criteria[1..] {
        let mut tests = Vec::new();
        for (v, &i) in row.iter().zip(&columns) {
            if !v.blank() {
                tests.push((i, Condition::parse(v).ok_or("#VALUE!")?));
            }
        }
        alternatives.push(tests);
    }
    let mut matches = Vec::new();
    for row in &table[1..] {
        if alternatives.iter().any(|tests| {
            tests
                .iter()
                .all(|(i, test)| test.matches(&row[*i]) == Some(true))
        }) {
            matches.push(row[output].clone());
        }
    }
    let code = match name {
        "DGET" => {
            return match matches.as_slice() {
                [one] => Ok(one.clone()),
                [] => Err("#VALUE!".into()),
                _ => Err("#NUM!".into()),
            };
        }
        "DAVERAGE" => 1,
        "DCOUNT" => 2,
        "DCOUNTA" => 3,
        "DMAX" => 4,
        "DMIN" => 5,
        "DPRODUCT" => 6,
        "DSTDEV" => 7,
        "DSTDEVP" => 8,
        "DSUM" => 9,
        "DVAR" => 10,
        "DVARP" => 11,
        _ => unreachable!(),
    };
    super::samples::subtotal(code, &matches).map(Number)
}
