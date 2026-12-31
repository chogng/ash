use super::Answer;
use super::Arg;
use super::error;
use crate::Result;
use crate::Value;
use crate::Value::Number;
use std::collections::HashSet;
use std::rc::Rc;

// Welford's update, relative to the first observation so small differences
// remain representable even when the input has a large constant offset.
#[derive(Default)]
pub(crate) struct Moments {
    pub(super) count: usize,
    pub(super) origin: f64,
    pub(super) mean: f64,
    pub(super) squares: f64,
}

impl Moments {
    pub(super) fn push(&mut self, n: f64) -> (f64, f64) {
        if self.count == 0 {
            self.origin = n;
        }
        let x = n - self.origin;
        let delta = x - self.mean;
        self.count += 1;
        self.mean += delta / self.count as f64;
        self.squares += delta * (x - self.mean);
        (delta, x - self.mean)
    }

    pub(crate) fn add(&mut self, value: &Value) {
        match value {
            Number(n) => {
                self.push(*n);
            }
            Value::Array(rows) => {
                for cell in rows.iter().flatten() {
                    self.add(cell);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn result(&self, name: &str) -> crate::Result<Value> {
        let population = matches!(name, "STDEVP" | "STDEV.P" | "VARP" | "VAR.P");
        if self.count <= usize::from(!population) {
            return Err("#DIV/0!".into());
        }
        let denominator = self.count as f64 - f64::from(!population);
        let variance = self.squares / denominator;
        Ok(Number(if name.starts_with("STDEV") {
            variance.sqrt()
        } else {
            variance
        }))
    }
}

// A streaming reduction has the same state and order of operations for
// worksheet reads, foreground batches, SUBTOTAL and database criteria.
pub(crate) enum Reduction {
    Count(usize),
    CountAll(usize),
    Min(Option<f64>),
    Max(Option<f64>),
    Sum {
        total: f64,
        correction: f64,
        count: usize,
        average: bool,
    },
    Variance {
        stats: Moments,
        name: &'static str,
    },
}

impl Reduction {
    pub(crate) fn new(name: &str) -> Option<Self> {
        Some(match name {
            "MIN" => Self::Min(None),
            "MAX" => Self::Max(None),
            "COUNT" => Self::Count(0),
            "COUNTA" => Self::CountAll(0),
            "SUM" | "AVERAGE" => Self::Sum {
                total: 0.,
                correction: 0.,
                count: 0,
                average: name == "AVERAGE",
            },
            _ => Self::Variance {
                stats: Moments::default(),
                name: match name {
                    "STDEV" | "STDEV.S" => "STDEV.S",
                    "STDEVP" | "STDEV.P" => "STDEV.P",
                    "VAR" | "VAR.S" => "VAR.S",
                    "VARP" | "VAR.P" => "VAR.P",
                    _ => return None,
                },
            },
        })
    }

    pub(crate) fn uses_moments(&self) -> bool {
        matches!(self, Self::Variance { .. })
    }

    // Excel counts directly supplied booleans and numeric strings, but
    // only numeric cells in references. Errors are nonempty cells for COUNTA.
    pub(crate) fn accept(&mut self, result: Result<Value>, direct: bool) -> Result<()> {
        match result {
            Ok(Number(n)) => self.push(n),
            Err(e) if &*e == "#CYCLE!" => return Err(e),
            Err(_) if matches!(self, Self::Count(_)) => {}
            Err(_) if matches!(self, Self::CountAll(_)) => self.push(1.),
            Err(e) => return Err(e),
            Ok(v)
                if direct
                    && !matches!(self, Self::CountAll(_))
                    && matches!(v, Value::Bool(_) | Value::Text(_)) =>
            {
                match v.number() {
                    Ok(n) => self.push(n),
                    Err(_) if matches!(self, Self::Count(_)) => {}
                    Err(e) => return Err(e),
                }
            }
            Ok(v) => self.add(&v),
        }
        Ok(())
    }

    pub(crate) fn add(&mut self, value: &Value) {
        match value {
            Value::Empty => {}
            Number(n) => self.push(*n),
            Value::Text(_) | Value::Bool(_) | Value::Error(_)
                if matches!(self, Self::CountAll(_)) =>
            {
                self.push(1.)
            }
            Value::Array(rows) => {
                for cell in rows.iter().flatten() {
                    self.add(cell);
                }
            }
            _ => {}
        }
    }

    pub(crate) fn push(&mut self, n: f64) {
        match self {
            Self::Count(count) | Self::CountAll(count) => *count += 1,
            Self::Min(min) => *min = Some(min.map_or(n, |x| x.min(n))),
            Self::Max(max) => *max = Some(max.map_or(n, |x| x.max(n))),
            Self::Sum {
                total,
                correction,
                count,
                ..
            } => {
                // Neumaier summation recovers small terms even when the
                // incoming magnitude exceeds the partial sum.
                let next = *total + n;
                *correction += if total.abs() >= n.abs() {
                    (*total - next) + n
                } else {
                    (n - next) + *total
                };
                *total = next;
                *count += 1;
            }
            Self::Variance { stats, .. } => {
                stats.push(n);
            }
        }
    }

    pub(crate) fn result(&self) -> Result<Value> {
        let value = match self {
            Self::Count(n) | Self::CountAll(n) => *n as f64,
            Self::Min(n) | Self::Max(n) => n.unwrap_or(0.),
            Self::Sum {
                total,
                correction,
                count,
                average,
            } => {
                if *average && *count == 0 {
                    return Err("#DIV/0!".into());
                }
                if *average {
                    (total + correction) / *count as f64
                } else {
                    total + correction
                }
            }
            Self::Variance { stats, name } => return stats.result(name),
        };
        Ok(Number(value))
    }
}

#[derive(Default)]
struct Pairs {
    x: Moments,
    y: Moments,
    cross: f64,
}

impl Pairs {
    fn push(&mut self, x: f64, y: f64) {
        self.cross += self.x.push(x).0 * self.y.push(y).1;
    }

    fn correlation(&self) -> f64 {
        let product = self.x.squares * self.y.squares;
        if product > 0. && product.is_finite() {
            self.cross / product.sqrt()
        } else {
            self.cross / self.x.squares.sqrt() / self.y.squares.sqrt()
        }
    }
}

pub(super) fn paired(name: &str, args: &[Arg]) -> Answer {
    let [left, right] = args else {
        return error("#VALUE!");
    };
    if left.len() != right.len() {
        return error("#N/A");
    }
    let mut stats = Pairs::default();
    for i in 0..left.len() {
        if let (Number(x), Number(y)) = (left.at(i), right.at(i)) {
            stats.push(*x, *y);
        }
    }
    if stats.x.count <= usize::from(name == "COVARIANCE.S")
        || matches!(name, "CORREL" | "PEARSON") && (stats.x.squares == 0. || stats.y.squares == 0.)
    {
        return error("#DIV/0!");
    }
    Some(Ok(Number(match name {
        "COVARIANCE.S" => stats.cross / (stats.x.count as f64 - 1.),
        "COVARIANCE.P" | "COVAR" => stats.cross / stats.x.count as f64,
        _ => stats.correlation(),
    })))
}

fn regression(name: &str, args: &[Value]) -> Result<Value> {
    let (target, inputs) = match name {
        "FORECAST" | "FORECAST.LINEAR" => (args.first(), &args[1..]),
        "TREND" | "GROWTH" => (args.get(2), args),
        _ => (None, args),
    };
    let exponential = matches!(name, "GROWTH" | "LOGEST");
    let constant = match name {
        "TREND" | "GROWTH" => args.get(3),
        "LINEST" | "LOGEST" => args.get(2),
        _ => None,
    }
    .map(Value::truth)
    .transpose()?
    .unwrap_or(true);
    let ys = &inputs[0];
    let xs = inputs.get(1);
    if ys.len() == 1 && constant && matches!(name, "LINEST" | "LOGEST") {
        let mut coefficients = vec![Number(f64::from(exponential)); xs.map_or(1, Value::len)];
        coefficients.push(Number(ys.at(0).number()?));
        return Ok(Value::Array(Rc::new(vec![coefficients])));
    }
    if xs.is_some_and(|v| v.len() != ys.len()) {
        return Err(
            if matches!(name, "LINEST" | "LOGEST" | "TREND" | "GROWTH") {
                "#REF!"
            } else {
                "#N/A"
            }
            .into(),
        );
    }
    let mut stats = Pairs::default();
    let (mut xy, mut xx) = (0., 0.);
    for (i, v) in ys.cells().enumerate() {
        let x = if let Some(xs) = xs {
            xs.at(i).number()?
        } else {
            (i + 1) as f64
        };
        let mut y = v.number()?;
        if exponential {
            if y <= 0. {
                return Err("#NUM!".into());
            }
            y = y.ln();
        }
        if constant {
            stats.push(x, y);
        } else {
            xy += x * y;
            xx += x * x;
        }
    }
    if name == "RSQ" {
        return Ok(Number(stats.correlation().powi(2)));
    }
    let slope = if constant {
        if stats.x.squares == 0. {
            return Err("#DIV/0!".into());
        }
        stats.cross / stats.x.squares
    } else {
        if xx == 0. {
            return Err("#DIV/0!".into());
        }
        xy / xx
    };
    // Work about the sampled origin. Subtracting explained variance from
    // total variance loses all the residual digits on nearly straight lines.
    if name == "STEYX" {
        if stats.x.count <= 2 {
            return Err("#DIV/0!".into());
        }
        let xs = &inputs[1];
        let mut norm = 0f64;
        for (x, y) in xs.cells().zip(ys.cells()) {
            let dx = (x.number()? - stats.x.origin) - stats.x.mean;
            let dy = (y.number()? - stats.y.origin) - stats.y.mean;
            norm = norm.hypot((-slope).mul_add(dx, dy));
        }
        return Ok(Number(norm / ((stats.x.count - 2) as f64).sqrt()));
    }
    let predict = |x: f64| {
        if constant {
            let dx = (x - stats.x.origin) - stats.x.mean;
            stats.y.origin + slope.mul_add(dx, stats.y.mean)
        } else {
            slope * x
        }
    };
    let value = match name {
        "INTERCEPT" => predict(0.),
        "SLOPE" => slope,
        "LINEST" | "LOGEST" => {
            let row = [slope, predict(0.)]
                .into_iter()
                .map(|x| Number(if exponential { x.exp() } else { x }))
                .collect();
            return Ok(Value::Array(Rc::new(vec![row])));
        }
        _ => predict(
            target
                .or(xs)
                .map(|v| v.at(0).number())
                .transpose()?
                .unwrap_or(1.),
        ),
    };
    Ok(Number(if exponential { value.exp() } else { value }))
}

fn weighted(args: &[Value]) -> Result<f64> {
    let (pairs, rest) = args.as_chunks::<2>();
    if !rest.is_empty() {
        return Err("#VALUE!".into());
    }
    let (mut total, mut weight) = (0., 0.);
    for [values, weights] in pairs {
        if values.len() != weights.len() {
            return Err("#VALUE!".into());
        }
        for (n, w) in values.cells().zip(weights.cells()) {
            let w = w.number()?;
            total += n.number()? * w;
            weight += w;
        }
    }
    if weight == 0. {
        return Err("#DIV/0!".into());
    }
    Ok(total / weight)
}

fn probability(args: &[Value]) -> Result<f64> {
    if args[0].len() != args[1].len() {
        return Err("#N/A".into());
    }
    let low = args[2].number()?;
    let high = args.get(3).unwrap_or(&args[2]).number()?;
    let (mut total, mut result) = (0., 0.);
    for (x, p) in args[0].cells().zip(args[1].cells()) {
        let p = p.number()?;
        if !(0.0..=1.).contains(&p) {
            return Err("#NUM!".into());
        }
        total += p;
        if (low..=high).contains(&x.number()?) {
            result += p;
        }
    }
    if (total - 1.).abs() > 1e-10 {
        return Err("#NUM!".into());
    }
    Ok(result)
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let result = match name {
        "SLOPE" | "INTERCEPT" | "FORECAST" | "FORECAST.LINEAR" | "RSQ" | "STEYX" | "LINEST"
        | "LOGEST" | "TREND" | "GROWTH" => return Some(regression(name, args)),
        "AVERAGE.WEIGHTED" => weighted(args),
        "PROB" => probability(args),
        "FREQUENCY" => {
            if args[0].len().saturating_mul(args[1].len()) > crate::LIMIT * 4 {
                return error("#NUM!");
            }
            let mut bins: Vec<_> = args[1]
                .cells()
                .filter_map(|v| if let Number(n) = v { Some(*n) } else { None })
                .enumerate()
                .collect();
            bins.sort_by(|a, b| a.1.total_cmp(&b.1));
            let mut counts = vec![0.; bins.len() + 1];
            for value in args[0].cells() {
                if let Number(n) = value {
                    let pos = bins.partition_point(|(_, limit)| limit < n);
                    counts[bins.get(pos).map_or(bins.len(), |b| b.0)] += 1.;
                }
            }
            return Some(Ok(Value::Array(Rc::new(
                counts.into_iter().map(|n| vec![Number(n)]).collect(),
            ))));
        }
        "MAXA" | "MINA" | "AVERAGEA" => {
            let mut values = args
                .iter()
                .flat_map(Value::cells)
                .filter(|v| !matches!(v, Value::Empty))
                .map(|v| {
                    if matches!(v, Value::Text(_)) {
                        0.
                    } else {
                        v.number().unwrap_or(0.)
                    }
                });
            match name {
                "MAXA" => Ok(values.reduce(f64::max).unwrap_or(0.)),
                "MINA" => Ok(values.reduce(f64::min).unwrap_or(0.)),
                _ => {
                    let mut count = 0;
                    let sum: f64 = values.by_ref().inspect(|_| count += 1).sum();
                    if count == 0 {
                        return error("#DIV/0!");
                    }
                    Ok(sum / f64::from(count))
                }
            }
        }
        "COUNTUNIQUE" => {
            let mut unique = HashSet::new();
            for value in args.iter().flat_map(Value::cells) {
                let key = match value {
                    Value::Error(e) => return error(e),
                    Value::Empty => (0, 0, ""),
                    Number(n) => (1, if *n == 0. { 0 } else { n.to_bits() }, ""),
                    Value::Text(s) => (2, 0, s.as_ref()),
                    Value::Bool(b) => (3, u64::from(*b), ""),
                    Value::Array(_) => unreachable!(),
                };
                unique.insert(key);
            }
            Ok(unique.len() as f64)
        }
        _ => return None,
    };
    Some(result.map(Number))
}
