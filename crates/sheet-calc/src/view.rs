//! Worksheet views operate on displayed values. They never change input
//! coordinates, evaluate formulas or mutate the worksheet.
use crate::LIMIT;
use crate::Result;
use crate::wire;
use std::cmp::Ordering;
use std::collections::HashMap;

fn number(raw: &str) -> Option<f64> {
    if !raw.is_empty() && raw.len() <= 9 && raw.as_bytes().iter().all(u8::is_ascii_digit) {
        return raw.parse::<u32>().ok().map(f64::from);
    }
    // ECMAScript trims the byte order mark and excludes NEXT LINE.
    let text = raw.trim_matches(|c: char| c == '\u{feff}' || c.is_whitespace() && c != '\u{85}');
    let (literal, percent) = match text.strip_suffix('%') {
        Some(value) => (value, true),
        None => (text, false),
    };
    let value = literal.parse::<f64>().ok().filter(|n| n.is_finite())?;
    Some(if percent { value / 100.0 } else { value })
}

pub fn numeric_bounds(values: impl Iterator<Item = f64>) -> [f64; 2] {
    values
        .filter(|n| n.is_finite())
        .fold([f64::INFINITY, f64::NEG_INFINITY], |[low, high], n| {
            [low.min(n), high.max(n)]
        })
}

fn duplicates(values: &[&str]) -> Vec<u8> {
    let mut numbers = HashMap::new();
    let mut labels = HashMap::new();
    let mut matches = vec![0; values.len()];
    for (index, text) in values.iter().enumerate() {
        if text.is_empty() {
            continue;
        }
        let original = match number(text) {
            // Finite numeric equivalents share a key, including both zeros.
            Some(n) => *numbers
                .entry(if n == 0.0 { 0 } else { n.to_bits() })
                .or_insert(index),
            None => *labels.entry(text.to_lowercase()).or_insert(index),
        };
        if original != index {
            matches[original] = 1;
            matches[index] = 1;
        }
    }
    matches
}

// Precompute operands once per condition. Extrema and duplicates always
// use the whole data column, before query and other filter exclusions.
pub(crate) enum Predicate {
    Blank(bool),
    Error,
    Equal {
        value: String,
        numeric: Option<f64>,
        negate: bool,
    },
    Contains(String, bool),
    Prefix(String),
    Suffix(String),
    Greater(f64),
    AtLeast(f64),
    Less(f64),
    AtMost(f64),
    Between(f64, f64),
}

impl Predicate {
    pub(crate) fn new(kind: &str, value: &str, upper: &str) -> Result<Self> {
        let numeric = |s| number(s).ok_or("Invalid numeric filter operand");
        Ok(match kind {
            "blank" => Self::Blank(true),
            "notBlank" => Self::Blank(false),
            "error" => Self::Error,
            "equal" | "notEqual" => Self::Equal {
                value: value.to_lowercase(),
                numeric: number(value),
                negate: kind == "notEqual",
            },
            "contains" | "notContains" => {
                Self::Contains(value.to_lowercase(), kind == "notContains")
            }
            "startsWith" => Self::Prefix(value.to_lowercase()),
            "endsWith" => Self::Suffix(value.to_lowercase()),
            "greater" => Self::Greater(numeric(value)?),
            "atLeast" => Self::AtLeast(numeric(value)?),
            "less" => Self::Less(numeric(value)?),
            "atMost" => Self::AtMost(numeric(value)?),
            "between" => Self::Between(numeric(value)?, numeric(upper)?),
            _ => return Err("Unknown worksheet condition".into()),
        })
    }

    pub(crate) fn matches(&self, text: &str) -> bool {
        match self {
            Self::Blank(blank) => text.is_empty() == *blank,
            Self::Error => matches!(
                text,
                "#CYCLE!"
                    | "#ERROR!"
                    | "#REF!"
                    | "#NAME?"
                    | "#DIV/0!"
                    | "#NUM!"
                    | "#VALUE!"
                    | "#N/A"
            ),
            Self::Equal {
                value,
                numeric,
                negate,
            } => {
                let equal = match (numeric, number(text)) {
                    (Some(a), Some(b)) => *a == b,
                    _ => text.to_lowercase() == *value,
                };
                (!negate || !text.is_empty()) && equal != *negate
            }
            Self::Contains(value, negate) => {
                (!negate || !text.is_empty()) && text.to_lowercase().contains(value) != *negate
            }
            Self::Prefix(value) => text.to_lowercase().starts_with(value),
            Self::Suffix(value) => text.to_lowercase().ends_with(value),
            Self::Greater(v) => number(text).is_some_and(|n| n > *v),
            Self::AtLeast(v) => number(text).is_some_and(|n| n >= *v),
            Self::Less(v) => number(text).is_some_and(|n| n < *v),
            Self::AtMost(v) => number(text).is_some_and(|n| n <= *v),
            Self::Between(a, b) => number(text).is_some_and(|n| n >= *a && n <= *b),
        }
    }
}

pub fn condition_mask(bytes: &[u8], kind: &str, value: &str, upper: &str) -> Result<Vec<u8>> {
    let values = wire::displayed(bytes)?;
    let predicate = match kind {
        "duplicate" => return Ok(duplicates(&values)),
        "minimum" | "maximum" => {
            let [min, max] = numeric_bounds(values.iter().filter_map(|v| number(v)));
            let target = if kind == "minimum" { min } else { max };
            return Ok(values
                .iter()
                .map(|s| u8::from(number(s) == Some(target)))
                .collect());
        }
        _ => Predicate::new(kind, value, upper)?,
    };
    Ok(values
        .iter()
        .map(|s| u8::from(predicate.matches(s)))
        .collect())
}

/// A transient selection of zero-based row offsets in the data region.
pub struct RowOrder {
    height: usize,
    rows: Vec<u32>,
}

impl RowOrder {
    pub fn new(height: usize) -> Result<Self> {
        if height > LIMIT {
            return Err("Too many worksheet rows".into());
        }
        Ok(Self {
            height,
            rows: (0..height as u32).collect(),
        })
    }

    pub fn filter(&mut self, bytes: &[u8], kind: &str, value: &str, upper: &str) -> Result<()> {
        let mask = condition_mask(bytes, kind, value, upper)?;
        self.check_size(mask.len())?;
        self.rows.retain(|&row| mask[row as usize] != 0);
        Ok(())
    }

    /// Sort numeric cells, returning the contiguous text segment for one
    /// localized sort in the host. Equal values keep their source order.
    pub fn sort(&mut self, bytes: &[u8], descending: bool) -> Result<std::ops::Range<usize>> {
        let values = wire::displayed(bytes)?;
        self.check_size(values.len())?;
        let mut numbers = Vec::new();
        let mut text = Vec::new();
        let mut blanks = Vec::new();
        for &row in &self.rows {
            let value = values[row as usize];
            if value.is_empty() {
                blanks.push(row);
            } else if let Some(n) = number(value) {
                numbers.push((row, n));
            } else {
                text.push(row);
            }
        }
        numbers.sort_by(|(_, a), (_, b)| {
            let order = a.partial_cmp(b).unwrap_or(Ordering::Equal);
            if descending { order.reverse() } else { order }
        });
        let start = if descending { 0 } else { numbers.len() };
        self.rows.clear();
        if descending {
            self.rows.extend_from_slice(&text);
        }
        self.rows.extend(numbers.into_iter().map(|(row, _)| row));
        if !descending {
            self.rows.extend_from_slice(&text);
        }
        self.rows.extend(blanks);
        Ok(start..start + text.len())
    }

    fn check_size(&self, length: usize) -> Result<()> {
        if length != self.height {
            return Err("Invalid worksheet column length".into());
        }
        Ok(())
    }

    pub fn rows(&self) -> &[u32] {
        &self.rows
    }
}
