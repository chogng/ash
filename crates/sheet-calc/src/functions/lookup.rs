use super::Answer;
use super::Arg;
use super::error;
use crate::Value;
use crate::Value::Bool;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;

pub(super) fn scalar(value: &Value) -> Answer {
    match value.at(0) {
        Empty => error("#VALUE!"),
        v => Some(Ok(v.clone())),
    }
}

fn same(a: &Value, b: &Value, lower: bool) -> bool {
    match (a, b) {
        (Text(x), Text(y)) if x.is_ascii() && y.is_ascii() => x.eq_ignore_ascii_case(y),
        (Text(x), Text(y)) if lower => x.to_lowercase() == y.to_lowercase(),
        (Text(x), Text(y)) => x.to_uppercase() == y.to_uppercase(),
        _ => a == b,
    }
}

fn index(args: &[Arg]) -> Answer {
    let Some(width) = args[0].width() else {
        return error("#VALUE!");
    };
    let row = args[1].scalar()?.number().ok()?;
    let col = if args.len() > 2 {
        args[2].scalar()?.number().ok()?
    } else {
        1.
    };
    if row < 0. || col < 0. {
        return error("#VALUE!");
    }
    if row.fract() != 0. || col.fract() != 0. {
        return error("#REF!");
    }
    let row = (row as usize).saturating_sub(1);
    let col = (col as usize).saturating_sub(1);
    if row >= args[0].len() / width || col >= width {
        return error("#REF!");
    }
    scalar(args[0].at(row * width + col))
}

fn table_lookup(args: &[Arg], horizontal: bool) -> Answer {
    let table = &args[1];
    let width = table.width()?;
    let col = args[2].scalar()?.number().ok()?;
    let (step, bound, stride) = if horizontal {
        (1, width, width)
    } else {
        (width, table.len(), 1)
    };
    if col == 0. {
        return error("#N/A");
    }
    if col < 0. || col.fract() != 0. {
        return None;
    }
    let key = args[0].scalar()?;
    let sorted = !matches!(
        args.get(3).and_then(Arg::scalar),
        Some(Bool(false) | Number(0.))
    );
    let mut candidate = None;
    if !horizontal
        && !sorted
        && let Some(positions) = table.candidates(key, true)
    {
        candidate = positions
            .iter()
            .map(|&i| i as usize)
            .find(|&i| i % width == 0 && same(key, table.at(i), true));
    } else {
        let mut past_key = false;
        for i in (0..bound).step_by(step) {
            let first = table.at(i);
            if same(key, first, true) {
                candidate = Some(i);
                break;
            }
            if sorted && !past_key {
                if matches!(key, Empty) || matches!(first, Empty) {
                    continue;
                }
                let before = match (first, key) {
                    (Text(a), Text(b)) => a.encode_utf16().cmp(b.encode_utf16()).is_le(),
                    (a, b) => a.number().unwrap_or(f64::NAN) <= b.number().unwrap_or(f64::NAN),
                };
                if before {
                    candidate = Some(i);
                } else {
                    past_key = true;
                }
            }
        }
    }
    let Some(row) = candidate else {
        return error("#N/A");
    };
    if col as usize
        > if horizontal {
            table.len() / width
        } else {
            width
        }
    {
        return error("#REF!");
    }
    scalar(table.at(row + (col as usize - 1) * stride))
}

pub(super) fn evaluate(name: &str, args: &[Arg]) -> Answer {
    if name == "INDEX" {
        return index(args);
    }
    if matches!(name, "VLOOKUP" | "HLOOKUP") {
        return table_lookup(args, name == "HLOOKUP");
    }
    let key = args[0].scalar()?;
    let range = &args[1];
    let lookup = matches!(name, "XLOOKUP" | "LOOKUP");
    let legacy = name == "MATCH";
    let mode_index = if lookup { 4 } else { 2 };
    let mode = match args.get(mode_index) {
        Some(Arg::Value(Number(n))) if matches!(*n, 0. | 1. | -1.) => *n,
        None => {
            if name == "LOOKUP" {
                -1.
            } else if legacy {
                1.
            } else {
                0.
            }
        }
        _ => return None,
    };
    let reverse = match args.get(mode_index + 1) {
        Some(Arg::Value(Number(n))) => *n < 0.,
        None => false,
        _ => return None,
    };
    let mut best = None;
    if mode == 0.
        && let Number(n) = key
        && let Some((first, end)) = range.bounds(*n)
    {
        if first < end {
            best = Some(if reverse { end - 1 } else { first });
        }
    } else if mode == 0.
        && let Some(positions) = range.candidates(key, false)
    {
        let mut rows = positions.iter().map(|&i| i as usize);
        let matches = |&i: &usize| same(key, range.at(i), false);
        best = if reverse {
            rows.rfind(matches)
        } else {
            rows.find(matches)
        };
    } else {
        let mut distance = f64::INFINITY;
        let mut nearest: Option<String> = None;
        for offset in 0..range.len() {
            let i = if reverse {
                range.len() - offset - 1
            } else {
                offset
            };
            let current = range.at(i);
            if same(key, current, false) {
                best = Some(i);
                break;
            }
            if mode != 0. {
                let direction = if legacy { -mode } else { mode };
                if let (Text(target), Text(value)) = (key, current) {
                    let value = value.to_uppercase();
                    let order = value
                        .encode_utf16()
                        .cmp(target.to_uppercase().encode_utf16());
                    if (order.is_gt() == (direction > 0.))
                        && nearest.as_ref().is_none_or(|prior| {
                            let cmp = value.encode_utf16().cmp(prior.encode_utf16());
                            if direction > 0. {
                                cmp.is_lt()
                            } else {
                                cmp.is_gt()
                            }
                        })
                    {
                        best = Some(i);
                        nearest = Some(value);
                    }
                    continue;
                }
                let delta = (current.number().unwrap_or(f64::NAN)
                    - key.number().unwrap_or(f64::NAN))
                    * direction;
                if delta > 0. && delta < distance {
                    best = Some(i);
                    distance = delta;
                }
            }
        }
    }
    match best {
        Some(i) if !lookup => Some(Ok(Number((i + 1) as f64))),
        Some(i) if args.len() == 2 => scalar(range.at(i)),
        Some(i) if i < args[2].len() => scalar(args[2].at(i)),
        Some(_) => error("#VALUE!"),
        None if lookup && args.len() > 3 => scalar(args[3].at(0)),
        None => error("#N/A"),
    }
}
