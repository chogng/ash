//! Cash flows use the same sign convention as Excel. Rates are per period
//! except for dated series, whose discount exponent is actual days / 365.
use super::Annuity;
use super::Answer;
use super::CashFlow;
use super::dates::financial_date;
use super::scalar::Kernel;
use super::scalar::NumericResult;
use crate::LIMIT;
use crate::Result;
use crate::Value;
use crate::Value::Number;

const NUM: &str = "#NUM!";

fn solve(guess: f64, evaluate: impl Fn(f64) -> (f64, f64)) -> NumericResult {
    let mut r = guess;
    for _ in 0..100 {
        if r <= -1. || !r.is_finite() {
            break;
        }
        let (value, slope) = evaluate(r);
        if slope == 0. || !slope.is_finite() || !value.is_finite() {
            break;
        }
        let step = value / slope;
        if step.abs() < 1e-12 {
            return Ok(r);
        }
        r = if step >= r + 1. {
            (r - 1.) / 2.
        } else {
            r - step
        };
    }
    Err(NUM)
}

// Excel XIRR uses a bracket whose resolution depends on the rate. The
// midpoint (including its residual) is observable in nested XNPV formulas.
// Periodic IRR and RATE have different convergence rules.
fn dated_bracket(
    guess: f64,
    npv: impl Fn(f64) -> f64,
) -> std::result::Result<(f64, f64), &'static str> {
    if guess < 0. {
        return Err(NUM);
    }
    let step = if guess == 0. { 1e-5 } else { guess };
    let initial = npv(0.);
    let crosses = |value: f64| {
        initial == 0. || value == 0. || value.is_sign_negative() != initial.is_sign_negative()
    };
    // Expand in both directions from zero. On the negative side, halve the
    // distance to the discount singularity at -1 instead of crossing it.
    let (mut positive, mut negative) = (step, -step);
    let (mut left, mut right) = (0., 0.);
    let mut bracket = None;
    for _ in 0..100 {
        if crosses(npv(positive)) {
            bracket = Some((right, positive));
            break;
        }
        if negative > -1. {
            let value = npv(negative);
            if value != 0. && crosses(value) {
                bracket = Some((negative, left));
                break;
            }
            left = negative;
        }
        right = positive;
        positive *= 2.;
        negative = (negative - 1.) / 2.;
    }
    let (mut lo, mut hi) = bracket.ok_or(NUM)?;
    for _ in 0..100 {
        let mid = (hi + lo) / 2.;
        if (hi - lo) / 2. <= 1e-8 * (0.5 + mid.abs()) {
            return Ok((lo, hi));
        }
        let value = npv(mid);
        if value.is_nan() {
            return Err(NUM);
        }
        if crosses(value) == (mid >= 0.) {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    Err(NUM)
}

fn rate(a: &[f64]) -> NumericResult {
    let (n, pmt, pv) = (a[0], a[1], a[2]);
    let fv = a.get(3).copied().unwrap_or(0.);
    let due = f64::from(a.get(4).copied().unwrap_or(0.) != 0.);
    if n == 0. {
        return Err(NUM);
    }
    solve(a.get(5).copied().unwrap_or(0.1), |r| {
        let change = (n * r.ln_1p()).exp_m1();
        let growth = change + 1.;
        let derivative = n * growth / (1. + r);
        let (factor, slope) = if r.abs() * n.abs() < 1e-7 {
            let slope = n * (n - 1.) / 2.;
            (n + r * slope, slope)
        } else {
            (change / r, (derivative - change / r) / r)
        };
        (
            pv * growth + pmt * (1. + r * due) * factor + fv,
            pv * derivative + pmt * (due * factor + (1. + r * due) * slope),
        )
    })
}

fn cumulative(a: &[f64], principal: bool) -> NumericResult {
    let (r, n, pv, start, end, due) = (a[0], a[1], a[2], a[3].trunc(), a[4].trunc(), a[5]);
    if r <= 0.
        || n <= 0.
        || pv <= 0.
        || start < 1.
        || start > end
        || end > n
        || !matches!(due, 0. | 1.)
    {
        return Err(NUM);
    }
    let pmt = Annuity::new(r, n, due).value(CashFlow::Payment, pv, 0.);
    // Subtract two balances instead of enumerating each payment.
    let balance = |k| {
        if k == 0. {
            pv
        } else {
            -Annuity::new(r, k, due).value(CashFlow::Future, pmt, pv) / (1. + due * r)
        }
    };
    let paid = balance(end) - balance(start - 1.);
    Ok(if principal {
        paid
    } else {
        pmt * (end - start + 1.) - paid
    })
}

fn dollar(a: &[f64], decimal: bool) -> NumericResult {
    let denominator = a[1].trunc();
    if a[1] < 0. {
        return Err(NUM);
    }
    if denominator == 0. {
        return Err("#DIV/0!");
    }
    let scale = 10f64.powf(denominator.log10().ceil()) / denominator;
    Ok(a[0].trunc() + a[0].fract() * if decimal { scale } else { 1. / scale })
}

fn fixed_decline(a: &[f64]) -> NumericResult {
    let (cost, salvage, life, period) = (a[0], a[1], a[2], a[3].trunc());
    let months = a.get(4).copied().unwrap_or(12.).trunc();
    if cost < 0.
        || salvage < 0.
        || life <= 0.
        || period < 1.
        || period > life + f64::from(months < 12.)
        || !(1.0..=12.).contains(&months)
    {
        return Err(NUM);
    }
    if cost == 0. {
        return Ok(0.);
    }
    let rate = (1000. * (1. - (salvage / cost).powf(1. / life))).round() / 1000.;
    let first = cost * rate * months / 12.;
    if period == 1. {
        return Ok(first);
    }
    let amount = (cost - first) * (1. - rate).powf(period - 2.) * rate;
    Ok(if period > life {
        amount * (1. - months / 12.)
    } else {
        amount
    })
}

fn declining(a: &[f64], variable: bool) -> NumericResult {
    let (cost, salvage, life) = (a[0], a[1], a[2]);
    let (start, end) = if variable {
        (a[3], a[4])
    } else {
        (a[3] - 1., a[3])
    };
    let factor = a.get(if variable { 5 } else { 4 }).copied().unwrap_or(2.);
    if cost < 0.
        || salvage < 0.
        || life <= 0.
        || start < 0.
        || end < start
        || end > life
        || factor <= 0.
    {
        return Err(NUM);
    }
    let rate = (factor / life).min(1.);
    if !variable || a.get(6).is_some_and(|&v| v != 0.) {
        let balance = |t: f64| {
            let initial = cost * (1. - rate).powf(t.floor());
            initial.max(salvage) - (initial * rate).min((initial - salvage).max(0.)) * t.fract()
        };
        return Ok(balance(start) - balance(end));
    }
    if end > LIMIT as f64 {
        return Err(NUM);
    }
    let mut balance = cost;
    let mut total = 0.;
    for i in 0..end.ceil() as usize {
        if balance <= salvage {
            break;
        }
        let t = i as f64;
        let amount = (balance * rate)
            .min(balance - salvage)
            .max((balance - salvage) / (life - t));
        total += amount * (end.min(t + 1.) - start.max(t)).max(0.);
        balance -= amount;
    }
    Ok(total)
}

pub(super) fn resolve(name: &str, arity: usize) -> Option<Kernel> {
    Some(match (name, arity) {
        ("CUMIPMT", 6) => |a| cumulative(a, false),
        ("CUMPRINC", 6) => |a| cumulative(a, true),
        ("RATE", 3..=6) => rate,
        ("SLN", 3) => |a| {
            if a[2] == 0. {
                Err("#DIV/0!")
            } else {
                Ok((a[0] - a[1]) / a[2])
            }
        },
        ("SYD", 4) => |a| {
            if a[3] <= 0. || a[3] > a[2] {
                return Err(NUM);
            }
            Ok((a[0] - a[1]) * (a[2] - a[3] + 1.) * 2. / (a[2] * (a[2] + 1.)))
        },
        ("DB", 4..=5) => fixed_decline,
        ("DDB", 4..=5) => |a| declining(a, false),
        ("VDB", 5..=7) => |a| declining(a, true),
        ("DOLLARDE", 2) => |a| dollar(a, true),
        ("DOLLARFR", 2) => |a| dollar(a, false),
        ("EFFECT", 2) => |a| {
            let n = a[1].trunc();
            if n < 1. || a[0] <= 0. {
                return Err(NUM);
            }
            Ok((n * (a[0] / n).ln_1p()).exp_m1())
        },
        ("NOMINAL", 2) => |a| {
            let n = a[1].trunc();
            if n < 1. || a[0] <= 0. {
                return Err(NUM);
            }
            Ok((a[0].ln_1p() / n).exp_m1() * n)
        },
        ("PDURATION", 3) => |a| {
            if a.iter().any(|&v| v <= 0.) {
                return Err(NUM);
            }
            Ok((a[2] / a[1]).ln() / a[0].ln_1p())
        },
        ("RRI", 3) => |a| {
            if a[0] <= 0. || a[1] == 0. || a[2] / a[1] < 0. {
                return Err(NUM);
            }
            Ok(((a[2] / a[1]).ln() / a[0]).exp_m1())
        },
        _ => return None,
    })
}

fn flow_values(input: &Value) -> impl Iterator<Item = f64> + '_ {
    input.cells().filter_map(|v| match v {
        Number(n) => Some(*n),
        _ => None,
    })
}

fn flows(name: &str, args: &[Value]) -> Result<f64> {
    let first = &args[0];
    match name {
        "NPV" => {
            let base = 1. + first.number()?;
            if base == 0. {
                return Err("#DIV/0!".into());
            }
            let mut factor = 1.;
            let mut total = 0.;
            for value in args[1..].iter().flat_map(flow_values) {
                factor /= base;
                total += value * factor;
            }
            Ok(total)
        }
        "FVSCHEDULE" => {
            let mut total = first.number()?;
            for v in args[1].cells() {
                match v {
                    Number(rate) => total *= 1. + rate,
                    Value::Empty => (),
                    _ => return Err("#VALUE!".into()),
                }
            }
            Ok(total)
        }
        "MIRR" => {
            let (finance, reinvest) = (1. + args[1].number()?, 1. + args[2].number()?);
            let (mut n, mut cost, mut income, mut discount) = (0, 0., 0., 1.);
            for value in flow_values(first) {
                income = income * reinvest + value.max(0.);
                cost -= value.min(0.) * discount;
                discount /= finance;
                n += 1;
            }
            if n < 2 || cost == 0. || income == 0. {
                return Err("#DIV/0!".into());
            }
            Ok((income / cost).powf(1. / f64::from(n - 1)) - 1.)
        }
        "IRR" => {
            let values: Vec<_> = flow_values(first).collect();
            if !values.iter().any(|&v| v > 0.) || !values.iter().any(|&v| v < 0.) {
                return Err(NUM.into());
            }
            let guess = args.get(1).map(Value::number).transpose()?.unwrap_or(0.1);
            solve(guess, |r| {
                // Horner's rule evaluates the polynomial and its derivative together.
                let q = 1. / (1. + r);
                let (mut sum, mut slope) = (0., 0.);
                for &amount in values.iter().rev() {
                    slope = slope * q + sum;
                    sum = sum * q + amount;
                }
                (sum, -slope * q * q)
            })
            .map_err(Into::into)
        }
        _ => {
            let (cash, dates) = if name == "XIRR" {
                (first, &args[1])
            } else {
                (&args[1], &args[2])
            };
            if cash.len() != dates.len() {
                return Err(NUM.into());
            }
            let mut series = Vec::with_capacity(cash.len());
            for (amount, date) in cash.cells().zip(dates.cells()) {
                series.push((amount.number()?, financial_date(date)?));
            }
            if name == "XNPV" {
                dated(&mut series, Some(first.number()?), 0.)
            } else {
                dated(
                    &mut series,
                    None,
                    args.get(2).map(Value::number).transpose()?.unwrap_or(0.1),
                )
            }
        }
    }
}

pub(crate) fn dated(series: &mut [(f64, f64)], rate: Option<f64>, guess: f64) -> Result<f64> {
    let base = series.first().ok_or(NUM)?.1.trunc();
    let (mut positive, mut negative) = (false, false);
    for (amount, day) in series.iter_mut() {
        let date = day.trunc();
        if !(1.0..=2958465.).contains(&date) || date < base {
            return Err(NUM.into());
        }
        *day = (date - base) / 365.;
        positive |= *amount > 0.;
        negative |= *amount < 0.;
    }
    if !positive || !negative {
        return Err(NUM.into());
    }
    let discounted = |r: f64, estimate: bool| {
        // The predictor can share a logarithm across all dates. Use
        // the original powers for final comparisons and XNPV.
        let log = if estimate { -r.ln_1p() } else { 0. };
        let base = 1. + r;
        let (mut total, mut slope) = (0., 0.);
        for &(amount, t) in series.iter() {
            let value = match t {
                0. => amount,
                1. => amount / base,
                _ if estimate => amount * (log * t).exp(),
                _ => amount / base.powf(t),
            };
            total += value;
            slope -= t * value;
        }
        (total, slope / base)
    };
    if let Some(rate) = rate {
        if rate <= 0. {
            return Err(NUM.into());
        }
        return Ok(discounted(rate, false).0);
    }

    // With all future payments of one sign the NPV is monotone.
    // Use Newton's estimate to predict the terminal Excel interval,
    // then certify both endpoints with the original cash flows.
    // Ties, multiple roots and failed predictions use full bisection.
    let mut future = series.iter().filter(|&&(v, t)| t > 0. && v != 0.);
    if guess >= 0.
        && let Some(&(first, _)) = future.next()
        && future.all(|&(v, _)| v.is_sign_negative() == first.is_sign_negative())
        && let Ok(root) = match &*series {
            [(pv, _), (fv, 1.)] => Ok(-fv / pv - 1.),
            _ => solve(guess, |r| discounted(r, true)),
        }
        && let Ok((lo, hi)) = dated_bracket(guess, |r| root - r)
        && discounted(lo, false).0 * first.signum() > 0.
        && discounted(hi, false).0 * first.signum() < 0.
    {
        return Ok((hi + lo) / 2.);
    }
    dated_bracket(guess, |r| discounted(r, false).0)
        .map(|(lo, hi)| (lo + hi) / 2.)
        .map_err(Into::into)
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    match (name, args.len()) {
        ("NPV", 2..)
        | ("FVSCHEDULE", 2)
        | ("IRR", 1..=2)
        | ("MIRR" | "XNPV", 3)
        | ("XIRR", 2..=3) => Some(flows(name, args).map(Number)),
        _ => None,
    }
}
