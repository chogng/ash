use super::Answer;
use super::error;
use crate::Value;

// Match decimal exponent shifting. Multiplication by a binary scale can
// move 1.005 just below 100.5. Reparse only near a rounding boundary.
pub(crate) fn round(name: &str, n: f64, places: f64) -> Option<f64> {
    if places.fract() != 0. || places.abs() > 15. {
        return None;
    }
    let value = n.abs();
    if value == 0. {
        return Some(n);
    }
    if !(1e-6..1e21).contains(&value) {
        return None;
    }
    let scale = 10u64.pow(places.abs() as u32) as f64;
    let mut shifted = if places >= 0. {
        value * scale
    } else {
        value / scale
    };
    if shifted >= 1e21 {
        return None;
    }
    let fraction = shifted.fract();
    let distance = if name == "ROUND" {
        (fraction - 0.5).abs()
    } else {
        fraction.min(1. - fraction)
    };
    if distance <= shifted * f64::EPSILON * 2. {
        shifted = format!("{value}e{}", places as i32).parse().ok()?;
    }
    let integer = match name {
        "ROUNDUP" => shifted.ceil(),
        "ROUNDDOWN" => shifted.floor(),
        _ => shifted.round(),
    };
    let result = if integer >= 9_007_199_254_740_992. {
        format!("{integer}e{}", -(places as i32)).parse().ok()?
    } else if places >= 0. {
        integer / scale
    } else {
        integer * scale
    };
    Some(result.copysign(n))
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let arg = |i: usize| args.get(i)?.number().ok();
    let places = || if args.len() == 1 { Some(0.) } else { arg(1) };
    let result = match name {
        "ROUND" | "ROUNDUP" | "ROUNDDOWN" => round(name, arg(0)?, places()?)?,
        "TRUNC" => {
            let n = arg(0)?;
            let digits = places()?;
            if digits.fract() != 0. || digits.abs() > 15. {
                return None;
            }
            let scale = 10f64.powi(digits as i32);
            (n * scale).trunc() / scale
        }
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
        "MOD" => {
            let (n, d) = (arg(0)?, arg(1)?);
            if d == 0. {
                return error("#DIV/0!");
            }
            if n < 0. || d < 0. {
                return None;
            }
            n % d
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
        "NPV" => {
            let mut values = args.iter().flat_map(Value::cells);
            let base = 1. + values.next()?.number().ok()?;
            let mut total = 0.;
            for (i, value) in values.enumerate() {
                total += value.number().ok()? / base.powf((i + 1) as f64);
            }
            total
        }
        _ => return None,
    };
    Some(Ok(Value::Number(result)))
}
