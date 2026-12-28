//! Eager functions receive evaluated arguments. None delegates the original
//! arguments to the host when its coercion or locale rules are needed.
mod criteria;
mod dates;
mod lookup;
mod numeric;
mod ranges;
mod text;

pub(crate) use self::numeric::round;
pub(crate) use self::ranges::Arg;
pub(crate) use self::ranges::Range;
use crate::Result;
use crate::Value;
use crate::Value::Array;
use crate::Value::Bool;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;

type Answer = Option<Result<Value>>;

fn error(message: &'static str) -> Answer {
    Some(Err(message.into()))
}

impl Value {
    fn len(&self) -> usize {
        match self {
            Array(rows) => rows.len() * rows[0].len(),
            _ => 1,
        }
    }

    fn at(&self, i: usize) -> &Value {
        match self {
            Array(rows) => {
                let width = rows[0].len();
                &rows[i / width][i % width]
            }
            v => v,
        }
    }

    fn cells(&self) -> impl Iterator<Item = &Value> {
        (0..self.len()).map(|i| self.at(i))
    }

    fn blank(&self) -> bool {
        matches!(self, Empty) || matches!(self, Text(t) if t.is_empty())
    }
}

pub(crate) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let first = args.first();
    let result = match name {
        "TRUE" => Bool(true),
        "FALSE" => Bool(false),
        "NA" => return error("#N/A"),
        "ISBLANK" => Bool(matches!(first?, Empty)),
        "ISNUMBER" => Bool(matches!(first?, Number(n) if n.is_finite())),
        "ISTEXT" => Bool(matches!(first?, Text(_))),
        "ISLOGICAL" => Bool(matches!(first?, Bool(_))),
        "NOT" => match first? {
            Text(_) => return error("#VALUE!"),
            Array(_) => Bool(false),
            value => Bool(!value.truth().ok()?),
        },
        "AND" | "OR" => {
            let mut result = None;
            for value in args.iter().flat_map(Value::cells) {
                if let Number(_) | Bool(_) = value {
                    let truth = value.truth().ok()?;
                    result = Some(if name == "AND" {
                        result.unwrap_or(true) && truth
                    } else {
                        result.unwrap_or(false) || truth
                    });
                }
            }
            let Some(answer) = result else {
                return error("#VALUE!");
            };
            Bool(answer)
        }
        "COUNTBLANK" | "COUNTA" => Number(
            args.iter()
                .flat_map(Value::cells)
                .filter(|v| v.blank() == (name == "COUNTBLANK"))
                .count() as f64,
        ),
        "ROWS" | "COLUMNS" => {
            let Array(rows) = first? else {
                return error("#VALUE!");
            };
            Number(if name == "ROWS" {
                rows.len()
            } else {
                rows[0].len()
            } as f64)
        }
        // The host unwraps tuple-like Formula.js results to the first scalar.
        "UNIQUE" => match first?.at(0) {
            Empty => return error("#VALUE!"),
            v => v.clone(),
        },
        "DATE" | "MONTH" | "YEAR" | "DAY" => return dates::evaluate(name, args),
        "TEXT" | "UPPER" | "LOWER" | "TRIM" | "LEN" | "LEFT" | "RIGHT" | "MID" => {
            return text::evaluate(name, args);
        }
        _ => return numeric::evaluate(name, args),
    };
    Some(Ok(result))
}

pub(crate) fn ranged(name: &str, args: &[Arg]) -> Answer {
    match name {
        "XLOOKUP" | "XMATCH" | "MATCH" | "VLOOKUP" | "INDEX" => lookup::evaluate(name, args),
        _ => criteria::evaluate(name, args),
    }
}
