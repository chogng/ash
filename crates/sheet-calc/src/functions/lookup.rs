use super::Answer;
use super::Arg;
use super::error;
use crate::Value;
use crate::Value::Bool;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;

fn scalar(value: &Value) -> Answer {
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
    if row.fract() != 0.
        || col.fract() != 0.
        || !matches!(args[1].scalar()?, Number(_))
        || args
            .get(2)
            .is_some_and(|v| !matches!(v.scalar(), Some(Number(_))))
    {
        return None;
    }
    let row = (row as usize).saturating_sub(1);
    let col = (col as usize).saturating_sub(1);
    if row >= args[0].len() / width || col >= width {
        return error("#REF!");
    }
    scalar(args[0].at(row * width + col))
}

fn vertical(args: &[Arg]) -> Answer {
    let table = &args[1];
    let width = table.width()?;
    let &Number(col) = args[2].scalar()? else {
        return None;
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
    if !sorted && let Some(positions) = table.candidates(key, true) {
        candidate = positions
            .iter()
            .map(|&i| i as usize)
            .find(|&i| i % width == 0 && same(key, table.at(i), true));
    } else {
        let mut past_key = false;
        for i in (0..table.len()).step_by(width) {
            let first = table.at(i);
            if same(key, first, true) {
                candidate = Some(i);
                break;
            }
            if sorted && !past_key {
                // Locale-dependent approximate ordering stays with the host.
                let (Number(target), Number(current)) = (key, first) else {
                    return None;
                };
                if current <= target {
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
    if col as usize > width {
        return error("#REF!");
    }
    scalar(table.at(row + col as usize - 1))
}

pub(super) fn evaluate(name: &str, args: &[Arg]) -> Answer {
    if name == "INDEX" {
        return index(args);
    }
    if name == "VLOOKUP" {
        return vertical(args);
    }
    let key = args[0].scalar()?;
    let range = &args[1];
    let lookup = name == "XLOOKUP";
    let legacy = name == "MATCH";
    let mode_index = if lookup { 4 } else { 2 };
    let mode = match args.get(mode_index) {
        Some(Arg::Value(Number(n))) if matches!(*n, 0. | 1. | -1.) => *n,
        None => {
            if legacy {
                1.
            } else {
                0.
            }
        }
        _ => return None,
    };
    if legacy && mode != 0. && (!matches!(key, Number(_)) || range.width().is_none()) {
        return None;
    }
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
                let (Number(target), Number(n)) = (key, current) else {
                    return None;
                };
                // MATCH specifies the opposite direction from XMATCH.
                let delta = (n - target) * if legacy { -mode } else { mode };
                if delta > 0.
                    && (delta < distance
                        || legacy && best.is_some_and(|j| range.at(j) == &Number(0.)))
                {
                    best = Some(i);
                    distance = delta;
                }
            }
        }
    }
    match best {
        Some(i) if !lookup => Some(Ok(Number((i + 1) as f64))),
        Some(i) if i < args[2].len() => scalar(args[2].at(i)),
        Some(_) => error("#VALUE!"),
        None if lookup && args.len() > 3 => scalar(args[3].at(0)),
        None => error("#N/A"),
    }
}
