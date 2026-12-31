use crate::Area;
use crate::Functions;
use crate::Result;
use crate::Value;
use std::borrow::Cow;
use std::collections::HashMap;

pub(crate) enum Expr {
    Literal(Value),
    Read(Area),
    Local(usize),
    Let(Vec<Expr>),
    Binary(&'static str, Box<(Expr, Expr)>),
    Call(String, Vec<Expr>),
}

impl Expr {
    // Estimate edge churn once per shared column. Constants and operators
    // may change without moving any references. Lazy reads are still checked
    // against the actual dependencies when each formula runs.
    pub(crate) fn same_reference_layout(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Read(a), Self::Read(b)) => a == b,
            (Self::Literal(_), Self::Literal(_)) | (Self::Local(_), Self::Local(_)) => true,
            (Self::Binary(_, a), Self::Binary(_, b)) => {
                a.0.same_reference_layout(&b.0) && a.1.same_reference_layout(&b.1)
            }
            (Self::Call(_, a), Self::Call(_, b)) | (Self::Let(a), Self::Let(b)) => {
                a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.same_reference_layout(y))
            }
            _ => false,
        }
    }

    pub(crate) fn may_spill(&self) -> bool {
        match self {
            Self::Read(a) => !a.single(),
            Self::Literal(_) | Self::Local(_) => false,
            Self::Binary(_, args) => args.0.may_spill() || args.1.may_spill(),
            Self::Let(_) => true,
            Self::Call(name, args) => match name.as_str() {
                "IF" | "IFNA" | "IFERROR" | "ISBLANK" | "ISNUMBER" | "ISLOGICAL" | "ISTEXT"
                | "ISNONTEXT" | "ROW" | "COLUMN" | "ISFORMULA" => args.iter().any(Self::may_spill),
                "FILTER" | "SPLIT" | "SORT" | "SORTN" | "CHOOSECOLS" | "CHOOSEROWS" | "TAKE"
                | "DROP" | "MMULT" | "UNIQUE" | "HSTACK" | "VSTACK" | "TRANSPOSE" | "FREQUENCY"
                | "LINEST" | "LOGEST" => true,
                "REGEXMATCH" | "REGEXEXTRACT" | "REGEXREPLACE" => {
                    args.first().is_some_and(Self::may_spill)
                }
                _ => false,
            },
        }
    }
}

pub(crate) fn parse(
    text: &str,
    names: &HashMap<String, Area>,
    functions: &dyn Functions,
) -> Result<Expr> {
    if text.len() > 4096 && text.encode_utf16().count() > 4096 {
        return Err("#NUM!".into());
    }
    let mut parser = Parser {
        rest: text.trim_start(),
        functions,
        names,
        locals: Vec::new(),
        depth: 0,
    };
    let expr = parser.expression(0)?;
    if !parser.rest.is_empty() {
        return Err("#ERROR!".into());
    }
    if let Expr::Read(a) = &expr
        && !a.single()
        && names.contains_key(&text.trim().to_uppercase())
    {
        return Err("#VALUE!".into());
    }
    Ok(expr)
}

fn address(token: &str) -> Option<(usize, usize)> {
    // Anchors affect copying, not the coordinates read by the evaluator.
    let token = token.strip_prefix('$').unwrap_or(token);
    let mut column = 0;
    let mut letters = 0;
    for byte in token.bytes().take_while(u8::is_ascii_uppercase) {
        if letters == 4 {
            return None;
        }
        column = column * 26 + usize::from(byte - b'A' + 1);
        letters += 1;
    }
    let digits = &token.as_bytes()[letters..];
    let digits = digits.strip_prefix(b"$").unwrap_or(digits);
    if column == 0 || digits.is_empty() || digits.len() > 6 || digits[0] == b'0' {
        return None;
    }
    let mut row = 0;
    for &byte in digits {
        if !byte.is_ascii_digit() {
            return None;
        }
        row = row * 10 + usize::from(byte - b'0');
    }
    Some((row - 1, column - 1))
}

struct Parser<'a> {
    rest: &'a str,
    functions: &'a dyn Functions,
    names: &'a HashMap<String, Area>,
    locals: Vec<String>,
    depth: usize,
}

impl<'a> Parser<'a> {
    fn take(&mut self, token: &str) -> bool {
        if let Some(rest) = self.rest.strip_prefix(token) {
            self.rest = rest.trim_start();
            return true;
        }
        false
    }

    fn identifier(&mut self) -> Cow<'a, str> {
        let mut borrowed = true;
        let n = self
            .rest
            .find(|c: char| {
                if c.is_ascii() {
                    borrowed &= !c.is_ascii_lowercase();
                    !c.is_ascii_alphanumeric() && !matches!(c, '_' | '.' | '$')
                } else {
                    borrowed = false;
                    c.is_whitespace()
                }
            })
            .unwrap_or(self.rest.len());
        let token = &self.rest[..n];
        self.rest = self.rest[n..].trim_start();
        // Cell references and built-in names usually arrive in upper case.
        if borrowed {
            Cow::Borrowed(token)
        } else {
            Cow::Owned(token.to_uppercase())
        }
    }

    fn expression(&mut self, minimum: u8) -> Result<Expr> {
        self.depth += 1;
        if self.depth > 96 {
            return Err("#NUM!".into());
        }
        let mut left = self.atom()?;
        let mut chain = 0;
        while let Some(first) = self.rest.bytes().next() {
            let (op, level) = match first {
                b'=' => ("=", 1),
                b'<' if self.rest.starts_with("<>") => ("<>", 1),
                b'<' if self.rest.starts_with("<=") => ("<=", 1),
                b'>' if self.rest.starts_with(">=") => (">=", 1),
                b'<' => ("<", 1),
                b'>' => (">", 1),
                b'&' => ("&", 2),
                b'+' => ("+", 3),
                b'-' => ("-", 3),
                b'*' => ("*", 4),
                b'/' => ("/", 4),
                b'^' => ("^", 5),
                _ => break,
            };
            if level < minimum {
                break;
            }
            chain += 1;
            if chain > 256 {
                return Err("#NUM!".into());
            }
            self.take(op);
            let right = self.expression(level + 1)?;
            left = Expr::Binary(op, Box::new((left, right)));
        }
        self.depth -= 1;
        Ok(left)
    }

    fn atom(&mut self) -> Result<Expr> {
        if self.take("(") {
            let value = self.expression(0)?;
            if !self.take(")") {
                return Err("#ERROR!".into());
            }
            return Ok(value);
        }
        let negative = self.take("-");
        if negative || self.take("+") {
            let sign = if negative { -1. } else { 1. };
            return Ok(Expr::Binary(
                "*",
                Box::new((Expr::Literal(Value::Number(sign)), self.expression(6)?)),
            ));
        }
        if self.rest.starts_with('"') {
            let mut text = String::new();
            self.rest = &self.rest[1..];
            loop {
                let end = self.rest.find('"').ok_or("#ERROR!")?;
                text.push_str(&self.rest[..end]);
                self.rest = &self.rest[end + 1..];
                if !self.rest.starts_with('"') {
                    break;
                }
                text.push('"');
                self.rest = &self.rest[1..];
            }
            self.rest = self.rest.trim_start();
            return Ok(Expr::Literal(Value::Text(text.into())));
        }
        if self
            .rest
            .get(..5)
            .is_some_and(|s| s.eq_ignore_ascii_case("#REF!"))
        {
            return Err("#REF!".into());
        }
        if self
            .rest
            .starts_with(|c: char| c.is_ascii_digit() || c == '.')
        {
            let mut n = self
                .rest
                .bytes()
                .take_while(|b| b.is_ascii_digit() || *b == b'.')
                .count();
            if matches!(self.rest.as_bytes().get(n), Some(b'e' | b'E')) {
                n += 1;
                if matches!(self.rest.as_bytes().get(n), Some(b'+' | b'-')) {
                    n += 1;
                }
                n += self.rest[n..]
                    .bytes()
                    .take_while(u8::is_ascii_digit)
                    .count();
            }
            let number = self.rest[..n].parse::<f64>().map_err(|_| "#ERROR!")?;
            self.rest = self.rest[n..].trim_start();
            return Ok(Expr::Literal(Value::Number(number)));
        }
        let name = self.identifier();
        if name.is_empty() {
            return Err(if self.rest.is_empty() {
                "#ERROR!"
            } else {
                "#NAME?"
            }
            .into());
        }
        if self.take("(") {
            if name == "LET" {
                return self.bindings();
            }
            let mut args = Vec::new();
            if !self.take(")") {
                loop {
                    let default = match (name.as_ref(), args.len()) {
                        ("PMT" | "PV" | "FV" | "NPER", 3)
                        | ("IPMT" | "PPMT", 4)
                        | ("RATE", 1 | 3 | 4)
                        | ("ACCRINT", 6) => Some(0.),
                        ("ACCRINT", 4) | ("ACCRINTM", 3) => Some(1000.),
                        ("VDB", 5) => Some(2.),
                        _ => None,
                    };
                    if let Some(n) = default
                        && self.rest.starts_with(',')
                    {
                        args.push(Expr::Literal(Value::Number(n)));
                    } else {
                        args.push(self.expression(0)?);
                    }
                    if !self.take(",") {
                        break;
                    }
                }
                if !self.take(")") {
                    return Err("#ERROR!".into());
                }
            }
            match name.as_ref() {
                "SIN" | "SQRT" | "ABS" if args.len() == 1 => {}
                "SUM" | "COUNT" | "MIN" | "MAX" | "AVERAGE" if !args.is_empty() => {}
                _ => self.functions.validate(&name, args.len())?,
            }
            return Ok(Expr::Call(name.into_owned(), args));
        }
        if let Some(index) = self.locals.iter().rposition(|s| *s == name) {
            return Ok(Expr::Local(index));
        }
        if let Some(a) = self.names.get(name.as_ref()) {
            return Ok(Expr::Read(*a));
        }
        if name == "TRUE" || name == "FALSE" {
            return Ok(Expr::Literal(Value::Bool(name == "TRUE")));
        }
        let (r, c) = address(&name).ok_or("#NAME?")?;
        let (y, x) = if self.take(":") {
            address(&self.identifier()).ok_or("#REF!")?
        } else {
            (r, c)
        };
        Ok(Expr::Read(Area {
            top: r.min(y),
            left: c.min(x),
            bottom: r.max(y),
            right: c.max(x),
        }))
    }

    fn bindings(&mut self) -> Result<Expr> {
        let start = self.locals.len();
        let mut parts = Vec::new();
        loop {
            let before = self.rest;
            let name = self.identifier().into_owned();
            if !self.take(",") {
                self.rest = before;
                break;
            }
            if !name.starts_with(|c: char| c.is_alphabetic() || c == '_')
                || name.contains(['.', '$'])
                || name.encode_utf16().count() > 100
                || address(&name).is_some()
                || matches!(name.as_str(), "TRUE" | "FALSE")
                || self.locals[start..].contains(&name)
            {
                return Err("#NAME?".into());
            }
            parts.push(self.expression(0)?);
            if !self.take(",") {
                return Err("#VALUE!".into());
            }
            self.locals.push(name);
        }
        if parts.is_empty() {
            return Err("#VALUE!".into());
        }
        parts.push(self.expression(0)?);
        self.locals.truncate(start);
        if !self.take(")") {
            return Err("#ERROR!".into());
        }
        Ok(Expr::Let(parts))
    }
}
