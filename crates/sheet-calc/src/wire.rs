use crate::LIMIT;
use crate::Result;
use crate::Value;
use std::collections::VecDeque;

// Little endian, versioned by the magic. All offsets are relative to this
// transaction's dimensions, never a 32-bit truncation of a stable Ash key.
const MAGIC: u32 = 0x31574853;
const FLAG: u32 = 1 << 31;

fn take<'a, const N: usize>(src: &mut &'a [u8]) -> Result<&'a [u8; N]> {
    let (value, rest) = src
        .split_first_chunk::<N>()
        .ok_or("Truncated sheet packet")?;
    *src = rest;
    Ok(value)
}

fn word(src: &mut &[u8]) -> Result<u32> {
    Ok(u32::from_le_bytes(*take(src)?))
}

pub(crate) enum Input<'a> {
    Literal(Value),
    Formula(&'a str),
    Shared(usize),
}

fn input<'a>(bytes: &mut &'a [u8]) -> Result<Input<'a>> {
    let tag = word(bytes)?;
    let raw = string(bytes, tag)?;
    if tag & FLAG == 0
        && let Some(text) = raw.strip_prefix('=')
    {
        return Ok(Input::Formula(text));
    }
    Ok(Input::Literal(Value::input(raw, tag & FLAG != 0)))
}

fn string<'a>(bytes: &mut &'a [u8], tag: u32) -> Result<&'a str> {
    let (data, rest) = bytes
        .split_at_checked((tag & !FLAG) as usize)
        .ok_or("Truncated cell")?;
    *bytes = rest;
    std::str::from_utf8(data).map_err(|_| "Invalid UTF-8".into())
}

// Filter and formatting inputs are already displayed. Preserve literal
// leading equals signs, percentages, leading zeros and embedded separators.
pub(crate) fn displayed(mut bytes: &[u8]) -> Result<Vec<&str>> {
    let mut cells = Vec::new();
    while !bytes.is_empty() {
        let size = word(&mut bytes)?;
        if cells.len() == LIMIT || size & FLAG != 0 {
            return Err("Invalid displayed cells".into());
        }
        cells.push(string(&mut bytes, size)?);
    }
    Ok(cells)
}

pub(crate) enum Column<'a> {
    Cells,
    Integers(&'a [u8]),
    Formula(&'a str, bool),
}

pub(crate) struct Batch<'a> {
    pub columns: Vec<Column<'a>>,
    overrides: VecDeque<(usize, Input<'a>)>,
    pub rows: usize,
    pub cols: usize,
    kind: u32,
    pub top: usize,
    pub left: usize,
    width: usize,
    count: usize,
    index: usize,
    bytes: &'a [u8],
}

impl<'a> Batch<'a> {
    pub fn new(mut bytes: &'a [u8]) -> Result<Self> {
        if word(&mut bytes)? != MAGIC {
            return Err("Unknown sheet protocol".into());
        }
        let kind = word(&mut bytes)?;
        let rows = word(&mut bytes)? as usize;
        let cols = word(&mut bytes)? as usize;
        let top = word(&mut bytes)? as usize;
        let left = word(&mut bytes)? as usize;
        let width = word(&mut bytes)? as usize;
        let count = word(&mut bytes)? as usize;
        if rows == 0
            || cols == 0
            || rows.saturating_mul(cols) > LIMIT
            || count > rows * cols
            || !(1..=7).contains(&kind)
            || kind == 6 && count == 0
            || matches!(kind, 1 | 5 | 7) && count != rows * cols
            || kind != 3
                && (width == 0
                    || width > cols
                    || !count.is_multiple_of(width)
                    || count / width > rows
                    || top > rows - count / width
                    || left > cols - width)
        {
            return Err("Invalid sheet rectangle".into());
        }
        // Whole sheets and subrectangles use one descriptor per column.
        // The high bit on a formula shifts its A1 references by the row.
        // With zero length it denotes a column of unsigned 32-bit integers.
        let mut columns = Vec::new();
        if matches!(kind, 5..=7) {
            for _ in 0..width {
                let tag = word(&mut bytes)?;
                columns.push(match tag {
                    0 => Column::Cells,
                    FLAG => {
                        let (data, rest) = bytes
                            .split_at_checked(4 * (count / width))
                            .ok_or("Truncated integer column")?;
                        bytes = rest;
                        Column::Integers(data)
                    }
                    _ => {
                        let formula = string(&mut bytes, tag)?
                            .strip_prefix('=')
                            .ok_or("Invalid formula column")?;
                        Column::Formula(formula, tag & FLAG != 0)
                    }
                });
            }
        }
        // An edited member of a formula column overrides its program before
        // graph construction. Consume the sparse entries in row-major order.
        let mut overrides = VecDeque::new();
        if kind == 7 {
            let length = word(&mut bytes)? as usize;
            if length == 0 || length > count {
                return Err("Invalid sheet override count".into());
            }
            let mut previous = None;
            for _ in 0..length {
                let key = word(&mut bytes)? as usize;
                if key >= count
                    || previous.is_some_and(|last| key <= last)
                    || !matches!(columns[key % width], Column::Formula(..))
                {
                    return Err("Invalid sheet override".into());
                }
                overrides.push_back((key, input(&mut bytes)?));
                previous = Some(key);
            }
        }
        Ok(Self {
            columns,
            overrides,
            rows,
            cols,
            top,
            left,
            width,
            count,
            kind,
            index: 0,
            bytes,
        })
    }

    pub fn full(&self) -> bool {
        self.kind != 3 && self.count == self.rows * self.cols
    }

    pub fn next_cell(&mut self) -> Result<Option<(usize, Input<'a>)>> {
        if self.index == self.count {
            if !self.bytes.is_empty() {
                return Err("Trailing sheet data".into());
            }
            return Ok(None);
        }
        let i = self.index;
        self.index += 1;
        let key = match self.kind {
            3 => word(&mut self.bytes)? as usize,
            5 | 7 => i,
            _ => (self.top + i / self.width) * self.cols + self.left + i % self.width,
        };
        if matches!(self.kind, 5..=7) {
            if self.kind == 7
                && let Some((_, value)) = self.overrides.pop_front_if(|(index, _)| *index == key)
            {
                return Ok(Some((key, value)));
            }
            let column = i % self.width;
            match &mut self.columns[column] {
                Column::Cells => {}
                Column::Integers(data) => {
                    let value = Value::Number(f64::from(word(data)?));
                    return Ok(Some((key, Input::Literal(value))));
                }
                Column::Formula(..) => return Ok(Some((key, Input::Shared(column)))),
            }
        }
        if key >= self.rows * self.cols {
            return Err("Cell outside sheet".into());
        }
        let value = if self.kind == 4 {
            let n = f64::from_le_bytes(*take(&mut self.bytes)?);
            if !n.is_finite() {
                return Err("Non-finite input".into());
            }
            Input::Literal(Value::Number(n))
        } else {
            input(&mut self.bytes)?
        };
        Ok(Some((key, value)))
    }
}

pub(crate) struct Delta {
    height: usize,
    width: usize,
    items: Vec<(u32, Option<u32>, Option<Value>)>,
}

impl Delta {
    pub fn new(height: usize, width: usize, count: usize) -> Self {
        Self {
            height,
            width,
            items: Vec::with_capacity(count),
        }
    }

    pub fn add(&mut self, row: usize, col: usize, spill: bool, value: Option<&Value>) {
        // Virtual cells may have disappeared outside the new bounds. Encode
        // their coordinates separately instead of using the new row pitch.
        let key = if spill {
            FLAG | row as u32
        } else {
            (row * self.width + col) as u32
        };
        self.items
            .push((key, spill.then_some(col as u32), value.cloned()));
    }

    pub fn finish(self) -> Vec<u8> {
        let entries = &self.items;
        let numeric = entries
            .iter()
            .all(|(k, _, v)| k & FLAG == 0 && matches!(v, Some(Value::Number(_))));
        let stride = if numeric && entries.len() >= 3 {
            let first = entries[0].0;
            let step = entries[1].0.wrapping_sub(first);
            (step > 0
                && entries
                    .windows(2)
                    .all(|w| w[1].0.checked_sub(w[0].0) == Some(step)))
            .then_some(step)
        } else {
            None
        };
        let kind: u32 = if stride.is_some() {
            1
        } else if numeric {
            2
        } else {
            3
        };
        let mut bytes = Vec::with_capacity(
            24 + entries.len()
                * match kind {
                    1 => 8,
                    2 => 12,
                    _ => 16,
                },
        );
        for field in [MAGIC, kind, self.height as u32, self.width as u32] {
            bytes.extend(field.to_le_bytes());
        }
        if let Some(step) = stride {
            bytes.extend(entries[0].0.to_le_bytes());
            bytes.extend(step.to_le_bytes());
        }
        for (key, col, value) in entries {
            if stride.is_none() {
                bytes.extend(key.to_le_bytes());
            }
            if let Some(col) = col {
                bytes.extend(col.to_le_bytes());
            }
            match value {
                Some(Value::Number(n)) => {
                    if !numeric {
                        bytes.extend(4u32.to_le_bytes());
                    }
                    bytes.extend(n.to_le_bytes());
                }
                Some(Value::Error(t)) => {
                    bytes.extend((FLAG | t.len() as u32).to_le_bytes());
                    bytes.extend(t.as_bytes());
                }
                Some(Value::Text(t)) => {
                    bytes.extend((FLAG | t.len() as u32).to_le_bytes());
                    bytes.extend(t.as_bytes());
                }
                Some(Value::Bool(b)) => bytes.extend((2 + u32::from(*b)).to_le_bytes()),
                Some(Value::Empty) => bytes.extend(1u32.to_le_bytes()),
                None => bytes.extend(0u32.to_le_bytes()),
                Some(Value::Array(_)) => unreachable!("arrays are published as individual cells"),
            }
        }
        bytes
    }
}
