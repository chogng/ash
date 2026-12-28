use crate::LIMIT;
use crate::Result;
use std::rc::Rc;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Empty,
    Number(f64),
    Bool(bool),
    Text(Rc<str>),
    Array(Rc<Vec<Vec<Value>>>),
}

impl Value {
    pub(crate) fn input(text: &str, literal: bool) -> Self {
        if !literal {
            if text.is_empty() {
                return Self::Empty;
            }
            if let Ok(n) = text.trim().parse::<f64>()
                && n.is_finite()
            {
                return Self::Number(n);
            }
        }
        Self::Text(text.into())
    }

    pub(crate) fn truth(&self) -> Result<bool> {
        match self {
            Self::Empty => Ok(false),
            Self::Bool(v) => Ok(*v),
            Self::Number(n) => Ok(*n != 0. && !n.is_nan()),
            Self::Text(s) => Ok(!s.is_empty()),
            Self::Array(_) => Err("#VALUE!".into()),
        }
    }

    pub(crate) fn number(&self) -> Result<f64> {
        match self {
            Self::Empty => Ok(0.),
            Self::Number(n) => Ok(*n),
            Self::Bool(b) => Ok(f64::from(*b)),
            Self::Text(s) => s
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .ok_or_else(|| "#VALUE!".into()),
            Self::Array(_) => Err("#VALUE!".into()),
        }
    }

    pub(crate) fn text(&self) -> String {
        match self {
            Self::Text(t) => t.to_string(),
            Self::Number(n) if *n == 0. => "0".to_string(),
            Self::Number(n) if n.abs() >= 1e21 => format!("{n:e}").replace('e', "e+"),
            Self::Number(n) if n.abs() < 1e-6 => format!("{n:e}"),
            Self::Number(n) => n.to_string(),
            Self::Bool(v) => v.to_string(),
            Self::Empty | Self::Array(_) => String::new(),
        }
    }

    fn compare(&self, op: &str, right: &Self) -> bool {
        use std::cmp::Ordering;
        let (same, order) = match (self, right) {
            (Self::Text(a), Self::Text(b)) => {
                let ord = a
                    .to_uppercase()
                    .encode_utf16()
                    .cmp(b.to_uppercase().encode_utf16());
                (ord.is_eq(), Some(ord))
            }
            (Self::Bool(a), Self::Bool(b)) => (a == b, Some(a.cmp(b))),
            (a, b) => {
                let coerce = |v: &Self| {
                    if matches!(v,Self::Text(s) if s.trim().is_empty()) {
                        0.
                    } else {
                        v.number().unwrap_or(f64::NAN)
                    }
                };
                let (n, m) = (coerce(a), coerce(b));
                (
                    matches!(a, Self::Empty | Self::Number(_))
                        && matches!(b, Self::Empty | Self::Number(_))
                        && n == m,
                    n.partial_cmp(&m),
                )
            }
        };
        match op {
            "=" => same,
            "<>" => !same,
            "<" => order.is_some_and(Ordering::is_lt),
            ">" => order.is_some_and(Ordering::is_gt),
            "<=" => order.is_some_and(Ordering::is_le),
            _ => order.is_some_and(Ordering::is_ge),
        }
    }

    pub(crate) fn binary(&self, op: &str, right: &Self) -> Result<Self> {
        if let Self::Array(a) = self {
            if let Self::Array(b) = right
                && (a.len() != b.len() || a[0].len() != b[0].len())
            {
                return Err("#VALUE!".into());
            }
            let rows = a
                .iter()
                .enumerate()
                .map(|(i, row)| {
                    row.iter()
                        .enumerate()
                        .map(|(j, v)| {
                            v.binary(
                                op,
                                if let Self::Array(b) = right {
                                    &b[i][j]
                                } else {
                                    right
                                },
                            )
                        })
                        .collect::<Result<Vec<_>>>()
                })
                .collect::<Result<Vec<_>>>()?;
            return Ok(Self::Array(Rc::new(rows)));
        }
        if let Self::Array(b) = right {
            let rows = b
                .iter()
                .map(|row| {
                    row.iter()
                        .map(|v| self.binary(op, v))
                        .collect::<Result<Vec<_>>>()
                })
                .collect::<Result<Vec<_>>>()?;
            return Ok(Self::Array(Rc::new(rows)));
        }
        let number = match op {
            "+" => self.number()? + right.number()?,
            "-" => self.number()? - right.number()?,
            "*" => self.number()? * right.number()?,
            "/" => {
                let divisor = right.number()?;
                if divisor == 0. {
                    return Err("#DIV/0!".into());
                }
                self.number()? / divisor
            }
            "^" => self.number()?.powf(right.number()?),
            "&" => {
                let text = self.text() + &right.text();
                if text.len() > LIMIT {
                    return Err("#VALUE!".into());
                }
                return Ok(Self::Text(text.into()));
            }
            _ => return Ok(Self::Bool(self.compare(op, right))),
        };
        Ok(Self::Number(number))
    }
}
