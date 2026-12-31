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
    let input = &args[0];
    let (rows, cols) = shape(input);
    if matches!(name, "CHOOSECOLS" | "CHOOSEROWS") {
        let horizontal = name == "CHOOSECOLS";
        let (size, other) = if horizontal {
            (cols, rows)
        } else {
            (rows, cols)
        };
        if (args.len() - 1).saturating_mul(other) > crate::LIMIT {
            return Err("#NUM!".into());
        }
        let indices = args[1..]
            .iter()
            .map(|v| {
                let n = v.number()?;
                if n.fract() != 0. || n == 0. || n.abs() > size as f64 {
                    return Err(VALUE.into());
                }
                Ok(if n < 0. {
                    size - (-n) as usize
                } else {
                    n as usize - 1
                })
            })
            .collect::<Result<Vec<_>>>()?;
        return Ok(rearrange(input, &indices, horizontal));
    }
    let slice = |arg: Option<&Value>, size: usize| -> Result<std::ops::Range<usize>> {
        let Some(v) = arg else {
            return Ok(0..size);
        };
        let n = v.number()?.trunc();
        let count = (n.abs() as usize).min(size);
        let range = match (name, n < 0.) {
            ("DROP", true) => 0..size - count,
            ("DROP", false) => count..size,
            (_, true) => size - count..size,
            (_, false) => 0..count,
        };
        if range.is_empty() {
            return Err("#CALC!".into());
        }
        Ok(range)
    };
    let columns = slice(args.get(2), cols)?;
    Ok(Array(Rc::new(
        slice(args.get(1), rows)?
            .map(|i| {
                columns
                    .clone()
                    .map(|j| input.at(i * cols + j).clone())
                    .collect()
            })
            .collect(),
    )))
}

fn unique(args: &[Value]) -> Result<Value> {
    let input = &args[0];
    let horizontal = flag(args, 1, false)?;
    let once = flag(args, 2, false)?;
    let (rows, cols) = shape(input);
    let (n, width) = if horizontal {
        (cols, rows)
    } else {
        (rows, cols)
    };
    let mut seen = std::collections::HashMap::new();
    let mut keep = Vec::new();
    for i in 0..n {
        let key: Vec<_> = (0..width)
            .map(|j| {
                let v = input.at(if horizontal {
                    j * cols + i
                } else {
                    i * cols + j
                });
                (std::mem::discriminant(v), v.text().to_lowercase())
            })
            .collect();
        let index = *seen.entry(key).or_insert_with(|| {
            keep.push(Some(i));
            keep.len() - 1
        });
        if once && keep[index] != Some(i) {
            keep[index] = None;
        }
    }
    let indices: Vec<_> = keep.into_iter().flatten().collect();
    if indices.is_empty() {
        return Err("#CALC!".into());
    }
    Ok(rearrange(input, &indices, horizontal))
}

fn stack(args: &[Value], horizontal: bool) -> Result<Value> {
    let (rows, cols) = args
        .iter()
        .map(shape)
        .fold((0usize, 0usize), |(r, c), (h, w)| {
            if horizontal {
                (r.max(h), c + w)
            } else {
                (r + h, c.max(w))
            }
        });
    if rows.saturating_mul(cols) > crate::LIMIT {
        return Err("#NUM!".into());
    }
    let mut data = vec![vec![Value::Error("#N/A"); cols]; rows];
    let (mut top, mut left) = (0, 0);
    for input in args {
        let (h, w) = shape(input);
        for i in 0..h {
            for j in 0..w {
                data[top + i][left + j] = input.at(i * w + j).clone();
            }
        }
        if horizontal {
            left += w;
        } else {
            top += h;
        }
    }
    Ok(Array(Rc::new(data)))
}

fn multiply(args: &[Value]) -> Result<Value> {
    let (m, k) = shape(&args[0]);
    let (h, n) = shape(&args[1]);
    if h != k
        || args
            .iter()
            .flat_map(Value::cells)
            .any(|v| !matches!(v, Number(_)))
    {
        return Err(VALUE.into());
    }
    if m.saturating_mul(n) > crate::LIMIT
        || m.saturating_mul(n).saturating_mul(k) > crate::LIMIT * 16
    {
        return Err("#NUM!".into());
    }
    let mut data = Vec::with_capacity(m);
    for i in 0..m {
        let mut row = Vec::with_capacity(n);
        for j in 0..n {
            let mut total = 0.;
            for z in 0..k {
                total += args[0].at(i * k + z).number()? * args[1].at(z * n + j).number()?;
            }
            row.push(Number(total));
        }
        data.push(row);
    }
    Ok(Array(Rc::new(data)))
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
        "MMULT" => multiply(args),
        "UNIQUE" => unique(args),
        "HSTACK" | "VSTACK" => stack(args, name == "HSTACK"),
        "TRANSPOSE" => {
            let (rows, cols) = shape(&args[0]);
            Ok(Array(Rc::new(
                (0..cols)
                    .map(|j| {
                        (0..rows)
                            .map(|i| args[0].at(i * cols + j).clone())
                            .collect()
                    })
                    .collect(),
            )))
        }
        "FILTER" => filter(args),
        "SORT" | "SORTN" => sort(args, name == "SORTN"),
        "SPLIT" => split(args),
        _ => select(name, args),
    }
}
