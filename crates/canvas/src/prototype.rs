//! Prototype expressions are data. Both imported trees and editor input
//! use the same bounded grammar. Variable reads remain lazy during playback.
use serde_json::Value;
use serde_json::json;

mod actions;
pub use actions::Actions;
pub use actions::Environment;

#[cfg(test)]
mod tests;

fn precedence(op: &str) -> Option<u8> {
    Some(match op {
        "or" => 1,
        "and" => 2,
        "==" | "!=" => 3,
        "<" | "<=" | ">" | ">=" => 4,
        "+" | "-" => 5,
        "*" | "/" => 6,
        _ => return None,
    })
}

fn scalar(v: &Value) -> Option<&'static str> {
    match v {
        Value::String(_) => Some("string"),
        Value::Number(_) => Some("number"),
        Value::Bool(_) => Some("boolean"),
        _ => None,
    }
}

pub fn valid(root: &Value) -> bool {
    let mut work = vec![(root, 0)];
    let mut count = 0;
    while let Some((node, depth)) = work.pop() {
        count += 1;
        if count > 256 || depth > 32 {
            return false;
        }
        let Some(map) = node.as_object() else {
            return false;
        };
        let op = node["operator"].as_str();
        match node["kind"].as_str() {
            Some("literal")
                if map.len() == 2
                    && scalar(&node["value"]).is_some()
                    && node["value"]
                        .as_str()
                        .is_none_or(|s| s.encode_utf16().count() <= 4096) =>
            {
                ()
            }
            Some("variable")
                if map.len() == 2
                    && node["id"]
                        .as_str()
                        .is_some_and(|id| id.len() == 36 && uuid::Uuid::try_parse(id).is_ok()) =>
            {
                ()
            }
            Some("unary") if map.len() == 3 && matches!(op, Some("not" | "-")) => {
                work.push((&node["operand"], depth + 1))
            }
            Some("binary") if map.len() == 4 && op.and_then(precedence).is_some() => {
                work.push((&node["left"], depth + 1));
                work.push((&node["right"], depth + 1));
            }
            _ => return false,
        }
    }
    true
}

/// Missing library variables have unknown types. A known type conflict
/// rejects the expression even in a branch that could short-circuit.
pub fn infer<'a>(node: &Value, variables: &'a Value) -> Option<&'a str> {
    fn visit<'a>(node: &Value, vars: &'a Value) -> Option<&'a str> {
        let op = node["operator"].as_str().unwrap_or_default();
        match node["kind"].as_str()? {
            "literal" => scalar(&node["value"]),
            "variable" => Some(
                vars.get(node["id"].as_str()?)
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            ),
            "unary" => {
                let expected = if op == "not" { "boolean" } else { "number" };
                let t = visit(&node["operand"], vars)?;
                (t.is_empty() || t == expected).then_some(expected)
            }
            "binary" => {
                let a = visit(&node["left"], vars)?;
                let b = visit(&node["right"], vars)?;
                let types = || [a, b].into_iter().filter(|s| !s.is_empty());
                match op {
                    "and" | "or" => types().all(|t| t == "boolean").then_some("boolean"),
                    "==" | "!=" => (a.is_empty() || b.is_empty() || a == b).then_some("boolean"),
                    "+" if types().all(|t| matches!(t, "string" | "number")) => {
                        Some(if a == "string" || b == "string" {
                            "string"
                        } else if a.is_empty() || b.is_empty() {
                            ""
                        } else {
                            "number"
                        })
                    }
                    _ if types().all(|t| t == "number") => Some(if precedence(op) == Some(4) {
                        "boolean"
                    } else {
                        "number"
                    }),
                    _ => None,
                }
            }
            _ => None,
        }
    }
    valid(node).then(|| visit(node, variables))?
}

fn operand(token: &str, variables: &[Value]) -> Option<Value> {
    if token.starts_with('"') || matches!(token, "true" | "false") {
        let literal: Value = serde_json::from_str(token).ok()?;
        return Some(json!({"kind":"literal","value":literal}));
    }
    if matches!(token.as_bytes().first(), Some(b'0'..=b'9' | b'.')) {
        let n = token.parse::<f64>().ok()?;
        return n.is_finite().then(|| json!({"kind":"literal","value":n}));
    }
    let (index, name) = if let Some(id) = token.strip_prefix("@{").and_then(|s| s.strip_suffix('}'))
    {
        (0, id.to_owned())
    } else if let Some(name) = token.strip_prefix('`').and_then(|s| s.strip_suffix('`')) {
        let mut chars = name.chars().peekable();
        let mut result = String::new();
        while let Some(c) = chars.next() {
            if c == '\\' && matches!(chars.peek(), Some('`' | '\\')) {
                result.push(chars.next()?);
            } else {
                result.push(c);
            }
        }
        (1, result)
    } else {
        (1, token.to_owned())
    };
    let mut matches = variables.iter().filter(|v| v[index] == name);
    let variable = matches.next()?;
    if matches.next().is_some() {
        return None;
    }
    Some(json!({"kind":"variable","id":variable[0]}))
}

/// The text host supplies Unicode-aware tokens. Parsing, name resolution,
/// precedence and validation are identical on native and browser targets.
pub fn parse(tokens: &[String], variables: &[Value]) -> Option<Value> {
    fn expr(
        tokens: &mut &[String],
        vars: &[Value],
        min: u8,
        depth: usize,
        count: &mut usize,
    ) -> Option<Value> {
        if depth > 32 || *count > 256 {
            return None;
        }
        let (token, rest) = tokens.split_first()?;
        *tokens = rest;
        *count += 1;
        let mut left = match token.as_str() {
            "(" => {
                *count -= 1;
                let value = expr(tokens, vars, 0, depth + 1, count)?;
                let (end, rest) = tokens.split_first()?;
                if end != ")" {
                    return None;
                }
                *tokens = rest;
                value
            }
            "-" | "not" | "!" => {
                json!({"kind":"unary","operator":if token=="-"{"-"}else{"not"},"operand":expr(tokens,vars,7,depth+1,count)?})
            }
            ")" => return None,
            _ => operand(token, vars)?,
        };
        let mut height = depth;
        while let Some((op, rest)) = tokens.split_first() {
            let Some(prec) = precedence(op) else { break };
            if prec < min {
                break;
            }
            height += 1;
            if height > 33 {
                return None;
            }
            *count += 1;
            *tokens = rest;
            let right = expr(tokens, vars, prec + 1, depth + 1, count)?;
            let mut parent = json!({"kind":"binary","operator":op});
            parent["left"] = left;
            parent["right"] = right;
            left = parent;
        }
        Some(left)
    }
    let mut input = tokens;
    if input.len() > 1024 {
        return None;
    }
    let result = expr(&mut input, variables, 0, 1, &mut 0)?;
    (input.is_empty() && valid(&result)).then_some(result)
}

fn text(v: &Value) -> Option<String> {
    if let Some(s) = v.as_str() {
        return Some(s.to_owned());
    }
    Some(ryu_js::Buffer::new().format_finite(v.as_f64()?).to_owned())
}

pub fn evaluate(node: &Value, resolve: &mut impl FnMut(&str) -> Option<Value>) -> Option<Value> {
    fn visit(node: &Value, resolve: &mut impl FnMut(&str) -> Option<Value>) -> Option<Value> {
        let op = node["operator"].as_str().unwrap_or_default();
        match node["kind"].as_str()? {
            "literal" => return Some(node["value"].clone()),
            "variable" => return resolve(node["id"].as_str()?),
            "unary" => {
                let v = visit(&node["operand"], resolve)?;
                return Some(if op == "not" {
                    Value::Bool(!v.as_bool()?)
                } else {
                    Value::from(-v.as_f64()?)
                });
            }
            "binary" => (),
            _ => return None,
        }
        let a = visit(&node["left"], resolve)?;
        if op == "and" && a == false || op == "or" && a == true {
            return Some(a);
        }
        let b = visit(&node["right"], resolve)?;
        match op {
            "and" | "or" => {
                a.as_bool()?;
                Some(Value::Bool(b.as_bool()?))
            }
            "==" | "!=" if scalar(&a)? == scalar(&b)? => {
                let equal = if a.is_number() {
                    a.as_f64() == b.as_f64()
                } else {
                    a == b
                };
                Some(Value::Bool(equal == (op == "==")))
            }
            "+" if a.is_string() || b.is_string() => {
                let result = text(&a)? + &text(&b)?;
                (result.encode_utf16().count() <= 4096).then_some(Value::String(result))
            }
            _ => {
                let (a, b) = (a.as_f64()?, b.as_f64()?);
                let result = match op {
                    "<" => return Some(Value::Bool(a < b)),
                    "<=" => return Some(Value::Bool(a <= b)),
                    ">" => return Some(Value::Bool(a > b)),
                    ">=" => return Some(Value::Bool(a >= b)),
                    "+" => a + b,
                    "-" => a - b,
                    "*" => a * b,
                    "/" => a / b,
                    _ => return None,
                };
                result.is_finite().then(|| Value::from(result))
            }
        }
    }
    valid(node).then(|| visit(node, resolve))?
}

/// A navigation result describes the stack change. The host retains opaque
/// snapshots so back navigation restores the exact instance projections.
pub fn navigation(
    action: &str,
    frames: &[String],
    target: Option<&str>,
    history: bool,
    reset: bool,
) -> Option<&'static str> {
    match action {
        "back" => history.then_some("back"),
        "close" => (frames.len() > 1).then_some("close"),
        "navigate" if frames.len() == 1 && frames.first()? == target? => reset.then_some("reset"),
        "navigate" if target.is_some() => Some("push"),
        "swap" | "overlay" => {
            let target = target?;
            if frames.iter().any(|s| s == target) {
                return None;
            }
            Some(if action == "overlay" {
                "overlay"
            } else if frames.len() == 1 {
                "replace"
            } else {
                "swap"
            })
        }
        _ => None,
    }
}
