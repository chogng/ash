//! Only registered spill functions construct a result matrix. Scalar projections
//! validate every requested index before returning the first output cell.
use crate::Result;
use crate::Value;
use crate::Value::Array;
use crate::Value::Bool;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;
use std::cmp::Ordering;
use std::rc::Rc;

const VALUE: &str = "#VALUE!";
const NUM: &str = "#NUM!";

pub(super) fn shape(value: &Value) -> (usize, usize) {
    match value {
        Array(rows) => (rows.len(), rows[0].len()),
        _ => (1, 1),
    }
}

fn flag(args: &[Value], i: usize, default: bool) -> Result<bool> {
    args.get(i)
        .map(Value::truth)
        .transpose()
        .map(|v| v.unwrap_or(default))
}

fn select(name: &str, args: &[Value]) -> Result<Value> {
    let (rows, cols) = shape(&args[0]);
    let index = |input: &Value, size: usize| -> Result<usize> {
        let n = input.number()?;
        match name {
            "DROP" if n.trunc().abs() >= size as f64 => Err(NUM.into()),
            "DROP" => Ok(n as usize),
            "TAKE" if n.trunc() == 0. => Err(NUM.into()),
            "TAKE" => Ok(if n < 0. {
                size.saturating_sub(-n as usize)
            } else {
                0
            }),
            _ if n.fract() != 0. || n == 0. || n.abs() > size as f64 => Err(VALUE.into()),
            _ => Ok(if n < 0. {
                size - (-n) as usize
            } else {
                n as usize - 1
            }),
        }
    };
    let offset = if matches!(name, "DROP" | "TAKE") {
        index(&args[1], rows)? * cols
            + args
                .get(2)
                .map(|v| index(v, cols))
                .transpose()?
                .unwrap_or(0)
    } else {
        let (size, step) = if name == "CHOOSECOLS" {
            (cols, 1)
        } else {
            (rows, cols)
        };
        let first = index(&args[1], size)?;
        for v in &args[2..] {
            index(v, size)?;
        }
        first * step
    };
    match args[0].at(offset) {
        Empty => Err(VALUE.into()),
        v => Ok(v.clone()),
    }
}

fn rearrange(input: &Value, indices: &[usize], horizontal: bool) -> Value {
    let (rows, cols) = shape(input);
    let result = if horizontal {
        (0..rows)
            .map(|i| {
                indices
                    .iter()
                    .map(|j| input.at(i * cols + j).clone())
                    .collect()
            })
            .collect()
    } else {
        indices
            .iter()
            .map(|i| (0..cols).map(|j| input.at(i * cols + j).clone()).collect())
            .collect()
    };
    Array(Rc::new(result))
}

fn filter(args: &[Value]) -> Result<Value> {
    let (input, masks) = (&args[0], &args[1..]);
    let (masks, fallback) = if masks.len() > 1 && !matches!(masks.last(), Some(Array(_) | Bool(_)))
    {
        (&masks[..masks.len() - 1], masks.last())
    } else {
        (masks, None)
    };
    let horizontal = matches!(shape(&masks[0]),(1,n) if n>1);
    let (rows, cols) = shape(input);
    let (size, expected) = if horizontal {
        (cols, (1, cols))
    } else {
        (rows, (rows, 1))
    };
    if masks.iter().any(|v| shape(v) != expected) {
        return Err(VALUE.into());
    }
    let keep = (0..size)
        .filter(|&i| {
            masks.iter().all(|m| {
                let v = m.at(i);
                matches!(v,Text(s) if s.eq_ignore_ascii_case("true"))
                    || v.number().unwrap_or(0.) != 0.
            })
        })
        .collect::<Vec<_>>();
    if keep.is_empty() {
        return fallback.cloned().ok_or_else(|| "#N/A".into());
    }
    Ok(rearrange(input, &keep, horizontal))
}

#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
fn compare_text(a: &str, b: &str) -> Ordering {
    use js_sys::Array;
    use js_sys::Intl::Collator;
    use js_sys::Object;
    use js_sys::Reflect;
    use wasm_bindgen::JsValue;
    thread_local! {
        static COMPARE:js_sys::Function={
            let options=Object::new();
            let _=Reflect::set(&options,&"sensitivity".into(),&"accent".into());
            Collator::new(&Array::of1(&"en".into()),&options).compare()
        };
    }
    COMPARE.with(|f| {
        f.call2(&JsValue::UNDEFINED, &a.into(), &b.into())
            .ok()
            .and_then(|v| v.as_f64())
            .and_then(|n| n.partial_cmp(&0.))
            .unwrap_or_else(|| a.cmp(b))
    })
}

#[cfg(not(all(feature = "wasm", target_arch = "wasm32")))]
fn compare_text(a: &str, b: &str) -> Ordering {
    a.to_lowercase().cmp(&b.to_lowercase())
}

fn compare(a: &Value, b: &Value, ascending: bool) -> Ordering {
    let order = match (a, b) {
        (Empty, Empty) => Ordering::Equal,
        (Empty, _) => return Ordering::Greater,
        (_, Empty) => return Ordering::Less,
        (Number(x), Number(y)) => x.partial_cmp(y).unwrap_or(Ordering::Equal),
        (Text(x), Text(y)) => compare_text(x, y),
        (Bool(x), Bool(y)) => x.cmp(y),
        (Number(_), _) | (Text(_), Bool(_)) => Ordering::Less,
        _ => Ordering::Greater,
    };
    if ascending { order } else { order.reverse() }
}

fn sort(args: &[Value], limit: bool) -> Result<Value> {
    let input = &args[0];
    let (rows, cols) = shape(input);
    let num = |i, default| {
        args.get(i)
            .map(Value::number)
            .transpose()
            .map(|v| v.unwrap_or(default))
    };
    let horizontal = !limit && flag(args, 3, false)?;
    let (size, keys) = if horizontal {
        (cols, rows)
    } else {
        (rows, cols)
    };
    let key = num(if limit { 3 } else { 1 }, 1.)?;
    if key.fract() != 0. || key < 1. || key > keys as f64 {
        return Err(VALUE.into());
    }
    let key = key as usize - 1;
    let ascending = if limit {
        flag(args, 4, true)?
    } else {
        match num(2, 1.)? {
            1. => true,
            -1. => false,
            _ => return Err(VALUE.into()),
        }
    };
    let get = |i| {
        input.at(if horizontal {
            key * cols + i
        } else {
            i * cols + key
        })
    };
    let mut indices = (0..size).collect::<Vec<_>>();
    indices.sort_by(|&a, &b| compare(get(a), get(b), ascending));
    if limit {
        let (n, mode) = (num(1, 1.)?, num(2, 0.)?);
        if n.fract() != 0. || n < 1. || !matches!(mode, 0. | 1. | 2. | 3.) {
            return Err(VALUE.into());
        }
        let n = n as usize;
        match mode as usize {
            0 => indices.truncate(n),
            1 if n < size => {
                let last = get(indices[n - 1]);
                let end = n + indices[n..]
                    .iter()
                    .take_while(|&&i| compare(last, get(i), true).is_eq())
                    .count();
                indices.truncate(end);
            }
            2 | 3 => {
                let mut distinct = 0;
                let mut previous = None;
                indices.retain(|&i| {
                    let tied = previous.is_some_and(|j| compare(get(i), get(j), true).is_eq());
                    previous = Some(i);
                    distinct += usize::from(!tied);
                    distinct <= n && (!tied || mode == 3.)
                });
            }
            _ => {}
        }
    }
    Ok(rearrange(input, &indices, horizontal))
}

fn split(args: &[Value]) -> Result<Value> {
    let (s, delimiter) = (args[0].text(), args[1].text());
    if delimiter.is_empty() || s.encode_utf16().count() > 32767 {
        return Err(VALUE.into());
    }
    let skip = flag(args, 3, true)?;
    let mut row = Vec::new();
    let mut add = |part: &str| {
        if !skip || !part.is_empty() {
            row.push(Text(part.into()));
        }
    };
    if flag(args, 2, true)? && delimiter.len() > 1 {
        let chars = delimiter.chars().collect::<std::collections::HashSet<_>>();
        s.split(|c| chars.contains(&c)).for_each(&mut add);
    } else {
        s.split(&delimiter).for_each(&mut add);
    }
    if row.is_empty() {
        row.push(Text("".into()));
    }
    Ok(Array(Rc::new(vec![row])))
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Result<Value> {
    match name {
        "FILTER" => filter(args),
        "SORT" | "SORTN" => sort(args, name == "SORTN"),
        "SPLIT" => split(args),
        _ => select(name, args),
    }
}
