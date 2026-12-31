//! Sample statistics and hypothesis tests. Moments uses the same shifted
//! origin as the streaming variance and covariance kernels in the worksheet.
use super::Answer;
use super::Moments;
use super::Reduction;
use crate::Result;
use crate::Value;
use crate::Value::Number;
use statrs::distribution::ChiSquared;
use statrs::distribution::ContinuousCDF;
use statrs::distribution::FisherSnedecor;
use statrs::distribution::StudentsT;
use statrs::statistics::Data;
use statrs::statistics::OrderStatistics;
use statrs::statistics::Statistics;
use std::collections::HashMap;
use std::f64::consts::FRAC_1_SQRT_2;

fn numbers(args: &[Value]) -> impl Iterator<Item = f64> + '_ {
    args.iter().flat_map(Value::cells).filter_map(|v| match v {
        Number(n) => Some(*n),
        _ => None,
    })
}

fn sample(v: &Value) -> Moments {
    let mut stats = Moments::default();
    stats.add(v);
    stats
}

fn chi_test(x: &Value, y: &Value) -> Result<f64> {
    let shape = |value: &Value| match value {
        Value::Array(rows) => (rows.len(), rows[0].len()),
        _ => (1, 1),
    };
    let (rows, cols) = shape(x);
    if (rows, cols) != shape(y) || rows * cols < 2 {
        return Err("#N/A".into());
    }
    let df = if rows == 1 || cols == 1 {
        rows * cols - 1
    } else {
        (rows - 1) * (cols - 1)
    };
    let mut sum = 0.;
    for (v, w) in x.cells().zip(y.cells()) {
        if let (Number(observed), Number(expected)) = (v, w) {
            if *expected == 0. {
                return Err("#DIV/0!".into());
            }
            if *expected < 0. {
                return Err("#NUM!".into());
            }
            sum += (observed - expected).powi(2) / expected;
        }
    }
    Ok(ChiSquared::new(df as f64).map_err(|_| "#NUM!")?.sf(sum))
}

fn f_test(x: &Value, y: &Value) -> Result<f64> {
    let (x, y) = (sample(x), sample(y));
    if x.squares == 0. || y.squares == 0. {
        return Err("#DIV/0!".into());
    }
    let (m, n) = (x.count as f64 - 1., y.count as f64 - 1.);
    // Put the smaller variance in the numerator. The direct right tail
    // can otherwise round to zero for widely separated variances.
    let (vx, vy) = (x.squares / m, y.squares / n);
    let (m, n, f) = if vx <= vy {
        (m, n, vx / vy)
    } else {
        (n, m, vy / vx)
    };
    let d = FisherSnedecor::new(m, n).map_err(|_| "#DIV/0!")?;
    Ok(2. * d.cdf(f).min(d.sf(f)))
}

fn t_test(x: &Value, y: &Value, tails: f64, kind: f64) -> Result<f64> {
    if !matches!(tails, 1. | 2.) || !matches!(kind, 1. | 2. | 3.) {
        return Err("#NUM!".into());
    }
    let (diff, variance, df) = if kind == 1. {
        if x.len() != y.len() {
            return Err("#N/A".into());
        }
        let mut delta = Moments::default();
        for (a, b) in x.cells().zip(y.cells()) {
            if let (Number(a), Number(b)) = (a, b) {
                delta.push(a - b);
            }
        }
        let n = delta.count as f64;
        (
            delta.origin + delta.mean,
            delta.squares / (n - 1.) / n,
            n - 1.,
        )
    } else {
        let (x, y) = (sample(x), sample(y));
        let (m, n) = (x.count as f64, y.count as f64);
        if m < 2. || n < 2. {
            return Err("#DIV/0!".into());
        }
        let diff = (x.origin - y.origin) + (x.mean - y.mean);
        if kind == 2. {
            let df = m + n - 2.;
            (diff, (x.squares + y.squares) * (1. / m + 1. / n) / df, df)
        } else {
            // Welch-Satterthwaite degrees of freedom are fractional.
            let (p, q) = (x.squares / (m - 1.) / m, y.squares / (n - 1.) / n);
            (
                diff,
                p + q,
                (p + q).powi(2) / (p * p / (m - 1.) + q * q / (n - 1.)),
            )
        }
    };
    if variance <= 0. || !variance.is_finite() {
        return Err("#DIV/0!".into());
    }
    Ok(tails
        * StudentsT::new(0., 1., df)
            .map_err(|_| "#NUM!")?
            .sf(diff.abs() / variance.sqrt()))
}

fn z_test(args: &[Value]) -> Result<f64> {
    let x = sample(&args[0]);
    let n = x.count as f64;
    if n == 0. {
        return Err("#N/A".into());
    }
    let sd = match args.get(2) {
        Some(v) => v.number()?,
        None => (x.squares / (n - 1.)).sqrt(),
    };
    if sd <= 0. || !sd.is_finite() {
        return Err("#DIV/0!".into());
    }
    Ok(0.5 * libm::erfc(((x.origin - args[1].number()?) + x.mean) * n.sqrt() / sd * FRAC_1_SQRT_2))
}

fn describe(name: &str, args: &[Value]) -> Result<f64> {
    let data = || numbers(args);
    if matches!(name, "GEOMEAN" | "HARMEAN") {
        if name == "HARMEAN" && data().next().is_none() {
            return Err("#N/A".into());
        }
        if data().any(|x| x <= 0.) {
            return Err("#NUM!".into());
        }
        return Ok(if name == "GEOMEAN" {
            data().geometric_mean()
        } else {
            data().harmonic_mean()
        });
    }
    let mut stats = Moments::default();
    for x in data() {
        stats.push(x);
    }
    let n = stats.count as f64;
    let deviations = || data().map(|x| (x - stats.origin) - stats.mean);
    if name == "DEVSQ" {
        return if stats.count == 0 {
            Err("#NUM!".into())
        } else {
            Ok(stats.squares)
        };
    }
    if name == "AVEDEV" {
        return Ok(deviations().map(f64::abs).sum::<f64>() / n);
    }
    if stats.squares == 0. || n < 3. || (name == "KURT" && n < 4.) {
        return Err("#DIV/0!".into());
    }
    let sd = (stats.squares / (n - f64::from(name != "SKEW.P"))).sqrt();
    let normalized = deviations().map(|d| d / sd);
    if name == "KURT" {
        let total = normalized.map(|z| z.powi(4)).sum::<f64>();
        return Ok(
            (n * (n + 1.) * total / (n - 1.) - 3. * (n - 1.).powi(2)) / ((n - 2.) * (n - 3.))
        );
    }
    let total = normalized.map(|z| z.powi(3)).sum::<f64>();
    Ok(if name == "SKEW.P" {
        total / n
    } else {
        n * total / ((n - 1.) * (n - 2.))
    })
}

fn order(name: &str, args: &[Value]) -> Result<f64> {
    let all = matches!(name, "MEDIAN" | "MODE" | "MODE.SNGL" | "MODE.MULT");
    let mut data: Vec<_> = numbers(if all { args } else { &args[..1] }).collect();
    let n = data.len();
    if name.starts_with("MODE") {
        let mut counts = HashMap::new();
        let key = |x: f64| if x == 0. { 0 } else { x.to_bits() };
        for &x in &data {
            *counts.entry(key(x)).or_insert(0) += 1;
        }
        let max = counts.values().copied().max().unwrap_or(0);
        return data
            .into_iter()
            .find(|&x| max > 1 && counts[&key(x)] == max)
            .ok_or_else(|| "#N/A".into());
    }
    if n == 0 {
        return Err(if name.starts_with("PERCENTRANK") {
            "#N/A"
        } else {
            "#NUM!"
        }
        .into());
    }
    if name == "MEDIAN" {
        return Ok(Data::new(data).median());
    }
    let p = args.get(1).ok_or("#VALUE!")?.number()?;
    if matches!(name, "LARGE" | "SMALL") {
        let k = p as usize;
        if k == 0 || k > n {
            return Err("#NUM!".into());
        }
        return Ok(Data::new(data).order_statistic(if name == "LARGE" { n + 1 - k } else { k }));
    }
    data.sort_unstable_by(f64::total_cmp);
    if name == "TRIMMEAN" {
        if !(0.0..1.).contains(&p) {
            return Err("#NUM!".into());
        }
        let trim = (n as f64 * p / 2.) as usize;
        return Ok(data[trim..n - trim].iter().mean());
    }
    let exclusive = name.ends_with(".EXC");
    if name.starts_with("PERCENTRANK") {
        let digits = args.get(2).map(Value::number).transpose()?.unwrap_or(3.) as i32;
        if !(1..=100).contains(&digits) {
            return Err("#NUM!".into());
        }
        let i = data.partition_point(|&x| x < p);
        if i == n || p < data[0] {
            return Err("#N/A".into());
        }
        let offset = if data[i] == p {
            i as f64
        } else {
            i as f64 - (data[i] - p) / (data[i] - data[i - 1])
        };
        let rank = if exclusive {
            (offset + 1.) / (n + 1) as f64
        } else {
            offset / (n - 1) as f64
        };
        let scale = 10f64.powi(digits);
        return Ok((rank * scale).trunc() / scale);
    }
    // Excel INC and EXC interpolate at different ranks than statrs.quantile.
    let p = if name.starts_with("QUARTILE") {
        p.trunc() / 4.
    } else {
        p
    };
    let index = if exclusive {
        p * (n + 1) as f64 - 1.
    } else {
        p * (n - 1) as f64
    };
    if !(0.0..=1.).contains(&p) || index < 0. || index > (n - 1) as f64 {
        return Err("#NUM!".into());
    }
    let i = index as usize;
    Ok(if index.fract() == 0. {
        data[i]
    } else {
        data[i] + index.fract() * (data[i + 1] - data[i])
    })
}

fn rank(name: &str, args: &[Value]) -> Result<f64> {
    let target = args[0].number()?;
    let ascending = args.get(2).map(Value::number).transpose()?.unwrap_or(0.) != 0.;
    let (mut rank, mut ties) = (1., 0.);
    for x in numbers(&args[1..2]) {
        if x == target {
            ties += 1.;
        } else if (x < target) == ascending {
            rank += 1.;
        }
    }
    if ties == 0. {
        return Err("#N/A".into());
    }
    Ok(if name == "RANK.AVG" {
        rank + (ties - 1.) / 2.
    } else {
        rank
    })
}

fn aggregate(code: &Value, options: &Value, args: &[Value]) -> Result<f64> {
    if !(0.0..=7.).contains(&options.number()?) {
        return Err("#VALUE!".into());
    }
    let code = code.number()? as usize;
    if code <= 11 {
        return subtotal(code, args);
    }
    let order_names = [
        "MEDIAN",
        "MODE.SNGL",
        "LARGE",
        "SMALL",
        "PERCENTILE.INC",
        "QUARTILE.INC",
        "PERCENTILE.EXC",
        "QUARTILE.EXC",
    ];
    Ok(match code {
        12..=19 => order(order_names[code - 12], args)?,
        _ => return Err("#VALUE!".into()),
    })
}

pub(super) fn subtotal(code: usize, args: &[Value]) -> Result<f64> {
    let name = match code {
        1 => "AVERAGE",
        2 => "COUNT",
        4 => "MAX",
        5 => "MIN",
        7 => "STDEV.S",
        8 => "STDEV.P",
        9 => "SUM",
        10 => "VAR.S",
        11 => "VAR.P",
        3 => {
            return Ok(args
                .iter()
                .flat_map(Value::cells)
                .filter(|v| !v.blank())
                .count() as f64);
        }
        6 => return Ok(numbers(args).reduce(|a, b| a * b).unwrap_or(0.)),
        _ => return Err("#VALUE!".into()),
    };
    let mut reduction = Reduction::new(name).ok_or("#VALUE!")?;
    for value in args {
        reduction.add(value);
    }
    reduction.result()?.number()
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let result = match (name, args) {
        ("SUBTOTAL", [code, rest @ ..]) => {
            let Ok(n) = code.number() else {
                return super::error("#VALUE!");
            };
            if n.fract() != 0. {
                return super::error("#VALUE!");
            }
            subtotal(
                if n > 100. {
                    (n - 100.) as usize
                } else {
                    n as usize
                },
                rest,
            )
        }
        ("AGGREGATE", [code, options, rest @ ..]) if !rest.is_empty() => {
            aggregate(code, options, rest)
        }
        ("CHISQ.TEST" | "CHITEST", [x, y]) => chi_test(x, y),
        ("F.TEST" | "FTEST", [x, y]) => f_test(x, y),
        ("Z.TEST" | "ZTEST", [_, _, ..]) => z_test(args),
        ("T.TEST" | "TTEST", [x, y, t, k]) => t
            .number()
            .and_then(|tails| t_test(x, y, tails.trunc(), k.number()?.trunc())),
        ("RANK" | "RANK.EQ" | "RANK.AVG", [_, _, ..]) => rank(name, args),
        ("GEOMEAN" | "HARMEAN" | "AVEDEV" | "DEVSQ" | "KURT" | "SKEW" | "SKEW.P", _) => {
            describe(name, args)
        }
        (
            "MEDIAN" | "MODE" | "MODE.SNGL" | "MODE.MULT" | "LARGE" | "SMALL" | "TRIMMEAN"
            | "PERCENTILE" | "PERCENTILE.INC" | "PERCENTILE.EXC" | "QUARTILE" | "QUARTILE.INC"
            | "QUARTILE.EXC" | "PERCENTRANK" | "PERCENTRANK.INC" | "PERCENTRANK.EXC",
            [_, ..],
        ) => order(name, args),
        _ => return None,
    };
    Some(result.map(Number))
}
