use super::Answer;
use super::arrays::shape;
use super::error;
use super::round;
use super::scalar::NumericResult;
use crate::Result;
use crate::Value;

pub(super) fn factorial(n: f64) -> NumericResult {
    if !(0.0..171.).contains(&n) {
        return Err("#NUM!");
    }
    Ok((2..=n as u32).map(f64::from).product())
}

pub(super) fn arrangements(args: &[f64], combinations: bool) -> NumericResult {
    let (n, k) = (args[0].trunc(), args[1].trunc());
    if args[0] < 0. || args[1] < 0. || k > n {
        return Err("#NUM!");
    }
    // Avoid overflowing n! for small selections from a large set. Each
    // factor in the shorter binomial product is at least two.
    let count = if combinations { k.min(n - k) } else { k };
    if count > 1024. {
        return Err("#NUM!");
    }
    let mut result = 1.;
    for i in 1..=count as u32 {
        let x = f64::from(i);
        result *= if combinations {
            (n - count + x) / x
        } else {
            n - (x - 1.)
        };
    }
    Ok(result)
}

fn common(args: &[Value], least: bool) -> Result<f64> {
    let mut acc = if least { 1u64 } else { 0 };
    for value in args.iter().flat_map(Value::cells) {
        let n = value.number()?;
        if !(0.0..9007199254740992.).contains(&n) {
            return Err("#NUM!".into());
        }
        let (mut a, mut b) = (acc, n as u64);
        while b != 0 {
            (a, b) = (b, a % b);
        }
        acc = if least && a != 0 {
            (acc / a)
                .checked_mul(n as u64)
                .filter(|&n| n < 1 << 53)
                .ok_or("#NUM!")?
        } else {
            a
        };
    }
    Ok(acc as f64)
}

fn products(name: &str, args: &[Value]) -> Result<f64> {
    let len = args[0].len();
    if args
        .iter()
        .any(|a| a.len() != len || name == "SUMPRODUCT" && shape(a) != shape(&args[0]))
    {
        return Err(if name == "SUMPRODUCT" {
            "#VALUE!"
        } else {
            "#N/A"
        }
        .into());
    }
    let mut total = 0.;
    for i in 0..len {
        if name == "SUMPRODUCT" {
            total += args
                .iter()
                .map(|v| match v.at(i) {
                    Value::Number(n) => *n,
                    _ => 0.,
                })
                .product::<f64>();
        } else {
            let x = args[0].at(i).number()?;
            let y = args[1].at(i).number()?;
            total += match name {
                "SUMX2MY2" => x * x - y * y,
                "SUMX2PY2" => x * x + y * y,
                _ => (x - y).powi(2),
            };
        }
    }
    Ok(total)
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let arg = |i: usize| args.get(i)?.number().ok();
    let places = || if args.len() == 1 { Some(0.) } else { arg(1) };
    let result = match name {
        "ROUND" | "ROUNDUP" | "ROUNDDOWN" => round(name, arg(0)?, places()?)?,
        "TRUNC" => round("ROUNDDOWN", arg(0)?, places()?)?,
        "INT" => arg(0)?.floor(),
        "SIGN" => {
            let n = arg(0)?;
            if n == 0. { 0. } else { n.signum() }
        }
        "PI" => std::f64::consts::PI,
        "POWER" => {
            let (n, p) = (arg(0)?, arg(1)?);
            let result = n.powf(p);
            if result.is_nan() || (n == 0. && p == 0.) {
                return error("#NUM!");
            }
            result
        }
        "GCD" | "LCM" => return Some(common(args, name == "LCM").map(Value::Number)),
        "SUMSQ" => {
            let mut total = 0.;
            for v in args.iter().flat_map(Value::cells) {
                total += v.number().ok()?.powi(2);
            }
            total
        }
        "SUMPRODUCT" | "SUMX2MY2" | "SUMX2PY2" | "SUMXMY2" => {
            return Some(products(name, args).map(Value::Number));
        }
        "MMULT" => {
            let [Value::Array(x), Value::Array(y)] = args else {
                return error("#VALUE!");
            };
            if x[0].len() != y.len() {
                return error("#VALUE!");
            }
            let mut total = 0.;
            for (a, b) in x[0].iter().zip(y.iter()) {
                total += a.number().ok()? * b[0].number().ok()?;
            }
            total
        }
        "PRODUCT" => {
            let mut product = None;
            for v in args.iter().flat_map(Value::cells) {
                if !matches!(v, Value::Empty) {
                    product = Some(product.unwrap_or(1.) * v.number().ok()?);
                }
            }
            product.unwrap_or(0.)
        }
        _ => return None,
    };
    Some(Ok(Value::Number(result)))
}
