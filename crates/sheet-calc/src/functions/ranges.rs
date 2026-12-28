//! Shared input snapshots for lookups and conditional aggregates. Keep the
//! rectangular shape for INDEX, VLOOKUP and the host's array ABI.
use crate::Value;
use crate::Value::Array;
use crate::Value::Number;
use crate::Value::Text;
use std::cell::Cell;
use std::cell::OnceCell;
use std::hash::BuildHasher;
use std::hash::RandomState;
use std::rc::Rc;

pub(crate) enum Arg {
    Value(Value),
    Range(Rc<Range>),
}

impl Arg {
    pub(crate) fn into_value(self) -> Value {
        match self {
            Self::Value(v) => v,
            Self::Range(r) => Array(Rc::new(
                r.values.chunks(r.width).map(<[_]>::to_vec).collect(),
            )),
        }
    }

    pub(super) fn scalar(&self) -> Option<&Value> {
        match self {
            Self::Value(v) if !matches!(v, Array(_)) => Some(v),
            _ => None,
        }
    }

    pub(super) fn width(&self) -> Option<usize> {
        match self {
            Self::Value(Array(rows)) => Some(rows[0].len()),
            Self::Range(r) => Some(r.width),
            _ => None,
        }
    }

    pub(super) fn len(&self) -> usize {
        match self {
            Self::Value(v) => v.len(),
            Self::Range(r) => r.values.len(),
        }
    }

    pub(super) fn at(&self, i: usize) -> &Value {
        match self {
            Self::Value(v) => v.at(i),
            Self::Range(r) => &r.values[i],
        }
    }

    pub(super) fn numeric(&self) -> bool {
        matches!(self, Self::Range(r) if r.numbers == r.values.len())
    }

    pub(super) fn numbers(&self) -> Option<impl Iterator<Item = f64> + '_> {
        let Self::Range(r) = self else { return None };
        self.numeric().then(|| {
            r.values.iter().map(|v| match v {
                Number(x) => *x,
                _ => unreachable!(),
            })
        })
    }

    pub(super) fn text(&self) -> bool {
        matches!(self, Self::Range(r) if r.strings == r.values.len())
    }

    // Ascending numeric inputs permit exact bounds without a hash index.
    pub(super) fn bounds(&self, key: f64) -> Option<(usize, usize)> {
        let Self::Range(r) = self else { return None };
        if !self.numeric()
            || !r.ascending.get_or_init(|| {
                r.values
                    .windows(2)
                    .all(|p| matches!((&p[0], &p[1]), (Number(x), Number(y)) if x <= y))
            })
        {
            return None;
        }
        let first = r
            .values
            .partition_point(|v| matches!(v, Number(x) if *x < key));
        let end = r
            .values
            .partition_point(|v| matches!(v, Number(x) if *x <= key));
        Some((first, end))
    }

    // Buckets only narrow the search. Callers still compare every candidate
    // with the function's own equality rules, including case and coercion.
    pub(super) fn candidates(&self, key: &Value, lower: bool) -> Option<&[u32]> {
        let Self::Range(r) = self else { return None };
        if lower && matches!(key, Text(t) if !t.is_ascii() || r.unicode > 0) {
            return None;
        }
        if !matches!(key, Number(_) | Text(_)) {
            return None;
        }
        // For a one-off lookup a contiguous scan costs less than indexing.
        if !r.probed.replace(true) {
            return None;
        }
        let index = r.index.get_or_init(|| Index::new(&r.values));
        Some(&index.buckets[index.bucket(key)])
    }
}

pub(crate) struct Range {
    values: Vec<Value>,
    width: usize,
    numbers: usize,
    strings: usize,
    unicode: usize,
    probed: Cell<bool>,
    ascending: OnceCell<bool>,
    index: OnceCell<Index>,
}

impl Range {
    pub(crate) fn new(values: Vec<Value>, width: usize) -> Self {
        let mut numbers = 0;
        let mut strings = 0;
        let mut unicode = 0;
        for v in &values {
            numbers += usize::from(matches!(v, Number(_)));
            strings += usize::from(matches!(v, Text(_)));
            unicode += usize::from(matches!(v, Text(t) if !t.is_ascii()));
        }
        Self {
            values,
            width,
            numbers,
            strings,
            unicode,
            probed: Cell::new(false),
            ascending: OnceCell::new(),
            index: OnceCell::new(),
        }
    }

    pub(crate) fn update(&mut self, i: usize, value: Value) {
        self.ascending.take();
        let old = &self.values[i];
        self.numbers = self.numbers - usize::from(matches!(old, Number(_)))
            + usize::from(matches!(value, Number(_)));
        self.strings = self.strings - usize::from(matches!(old, Text(_)))
            + usize::from(matches!(value, Text(_)));
        self.unicode = self.unicode - usize::from(matches!(old, Text(t) if !t.is_ascii()))
            + usize::from(matches!(&value, Text(t) if !t.is_ascii()));
        if let Some(index) = self.index.get_mut() {
            let from = index.bucket(old);
            let to = index.bucket(&value);
            if from != to {
                let pos = i as u32;
                let source = &mut index.buckets[from];
                source.remove(source.partition_point(|&p| p < pos));
                let target = &mut index.buckets[to];
                target.insert(target.partition_point(|&p| p < pos), pos);
            }
        }
        self.values[i] = value;
    }
}

// A fixed number of buckets bounds storage even for a column of unique
// strings. Sorted offsets preserve duplicate order and floating-point sums.
struct Index {
    hash: RandomState,
    buckets: Vec<Vec<u32>>,
}

impl Index {
    fn new(values: &[Value]) -> Self {
        let mut index = Self {
            hash: RandomState::new(),
            buckets: vec![Vec::new(); values.len().div_ceil(8)],
        };
        for (i, value) in values.iter().enumerate() {
            let bucket = index.bucket(value);
            index.buckets[bucket].push(i as u32);
        }
        index
    }

    fn bucket(&self, value: &Value) -> usize {
        let hash = match value {
            Number(n) => self.hash.hash_one(if *n == 0. { 0 } else { n.to_bits() }),
            Text(s) => self.hash.hash_one(s.to_uppercase()),
            _ => 0,
        };
        hash as usize % self.buckets.len()
    }
}
