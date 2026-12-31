//! Scalar kernels shared by ordinary formulas and compiled columns.
use super::decimal::Multiple;
use crate::Result;
use crate::Value;
use std::f64::consts::FRAC_1_SQRT_2;
use std::f64::consts::PI;
use std::f64::consts::TAU;

// The platform log10 can differ by one ULP from libm (e.g. at 11 or 160).
// Use the renderer's intrinsic so switching evaluators preserves the last
// displayed digit. This is a single f64 import, independent of the catalog.
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
use js_sys::Math::log10;
#[cfg(not(all(feature = "wasm", target_arch = "wasm32")))]
fn log10(x: f64) -> f64 {
    x.log10()
}

#[derive(Clone, Copy)]
pub(crate) enum CashFlow {
    Payment,
    Present,
    Future,
}

// Fixed rates and terms are common across a filled column. Compute the
// growth and payment factors once, keeping the cash amounts as inputs.
#[derive(Clone, Copy)]
pub(crate) struct Annuity {
    growth: f64,
    factor: f64,
}

impl Annuity {
    pub(crate) fn new(rate: f64, periods: f64, due: f64) -> Self {
        if rate == 0. {
            return Self {
                growth: 1.,
                factor: periods,
            };
        }
        // Subtracting one from a rounded power loses small interest rates.
        let change = (periods * rate.ln_1p()).exp_m1();
        Self {
            growth: (1. + rate).powf(periods),
            factor: (1. + rate * due) * change / rate,
        }
    }

    pub(crate) fn value(self, kind: CashFlow, amount: f64, other: f64) -> f64 {
        match kind {
            CashFlow::Payment => -(other + amount * self.growth) / self.factor,
            CashFlow::Present => -(other + amount * self.factor) / self.growth,
            CashFlow::Future => -other * self.growth - amount * self.factor,
        }
    }
}

pub(super) type NumericResult = std::result::Result<f64, &'static str>;
pub(super) type Kernel = fn(&[f64]) -> NumericResult;

#[derive(Clone, Copy)]
pub(crate) enum ScalarFn {
    Numeric(Kernel),
    Security(Kernel, usize),
    Unary(fn(f64) -> f64),
    Log,
    Annuity(CashFlow),
    Interest,
    Principal,
    StraightLineInterest,
    Periods,
    Normal,
    StandardNormal,
    Standardize,
    Erf,
}

fn normal(z: f64, sd: f64, cumulative: f64) -> f64 {
    if cumulative != 0. {
        // Compute the lower tail directly, including when 1 + erf rounds to zero.
        0.5 * libm::erfc(-z * FRAC_1_SQRT_2)
    } else {
        (-0.5 * z * z).exp() / TAU.sqrt() / sd
    }
}

impl ScalarFn {
    pub(crate) fn resolve(name: &str, arity: usize) -> Option<Self> {
        Some(match (name, arity) {
            ("ABS", 1) => Self::Unary(f64::abs),
            ("SQRT", 1) => Self::Unary(f64::sqrt),
            ("SIN", 1) => Self::Unary(f64::sin),
            ("ACOS", 1) => Self::Unary(f64::acos),
            ("ACOSH", 1) => Self::Unary(f64::acosh),
            ("ASIN", 1) => Self::Unary(f64::asin),
            ("ASINH", 1) => Self::Unary(f64::asinh),
            ("ATAN", 1) => Self::Unary(f64::atan),
            ("ATANH", 1) => Self::Unary(f64::atanh),
            ("ATAN2", 2) => Self::Numeric(|a| {
                if a[0] == 0. && a[1] == 0. {
                    Err("#DIV/0!")
                } else {
                    Ok(a[1].atan2(a[0]))
                }
            }),
            ("COSH", 1) => Self::Unary(f64::cosh),
            ("SINH", 1) => Self::Unary(f64::sinh),
            ("TANH", 1) => Self::Unary(f64::tanh),
            ("EVEN", 1) => Self::Unary(|x| (2. * (x.abs() / 2.).ceil()).copysign(x)),
            ("ODD", 1) => Self::Unary(|x| (2. * (x.abs().ceil() / 2.).floor() + 1.).copysign(x)),
            ("MOD", 2) => Self::Numeric(|a| {
                let (x, d) = (a[0], a[1]);
                if d == 0. {
                    return Err("#DIV/0!");
                }
                let r = x % d;
                Ok(if r != 0. && r.is_sign_negative() != d.is_sign_negative() {
                    r + d
                } else {
                    r
                })
            }),
            ("QUOTIENT", 2) => Self::Numeric(|a| {
                if a[1] == 0. {
                    Err("#DIV/0!")
                } else {
                    Ok((a[0] / a[1]).trunc())
                }
            }),
            ("MROUND", 2) => Self::Numeric(super::decimal::nearest),
            ("CEILING", 1..=2) => Self::Numeric(|a| Multiple::Ceiling.apply(a)),
            ("FLOOR", 1..=2) => Self::Numeric(|a| Multiple::Floor.apply(a)),
            ("CEILING.MATH" | "CEILING.PRECISE" | "ISO.CEILING", 1..=3) => {
                Self::Numeric(|a| Multiple::CeilingMath.apply(a))
            }
            ("FLOOR.MATH" | "FLOOR.PRECISE", 1..=3) => {
                Self::Numeric(|a| Multiple::FloorMath.apply(a))
            }
            ("FACT", 1) => Self::Numeric(|a| super::numeric::factorial(a[0])),
            ("COMBIN", 2) => Self::Numeric(|a| super::numeric::arrangements(a, true)),
            ("PERMUT", 2) => Self::Numeric(|a| super::numeric::arrangements(a, false)),
            ("COS", 1) => Self::Unary(f64::cos),
            ("TAN", 1) => Self::Unary(f64::tan),
            ("EXP", 1) => Self::Unary(f64::exp),
            ("LN", 1) => Self::Unary(f64::ln),
            ("LOG10", 1) => Self::Unary(log10),
            ("LOG", 1..=2) => Self::Log,
            ("RADIANS", 1) => Self::Unary(|x| x * PI / 180.),
            ("DEGREES", 1) => Self::Unary(|x| x * 180. / PI),
            ("PMT", 3..=5) => Self::Annuity(CashFlow::Payment),
            ("PV", 3..=5) => Self::Annuity(CashFlow::Present),
            ("FV", 3..=5) => Self::Annuity(CashFlow::Future),
            ("IPMT", 4..=6) => Self::Interest,
            ("PPMT", 4..=6) => Self::Principal,
            ("ISPMT", 4) => Self::StraightLineInterest,
            ("NPER", 3..=5) => Self::Periods,
            ("NORM.DIST" | "NORMDIST", 4) => Self::Normal,
            ("NORM.S.DIST", 2) | ("NORMSDIST", 1) => Self::StandardNormal,
            ("STANDARDIZE", 3) => Self::Standardize,
            ("ERF", 1..=2) | ("ERF.PRECISE", 1) => Self::Erf,
            ("ERFC" | "ERFC.PRECISE", 1) => Self::Unary(libm::erfc),
            ("FISHER", 1) => Self::Unary(f64::atanh),
            ("FISHERINV", 1) => Self::Unary(f64::tanh),
            _ => {
                if let Some(kernel) = super::bonds::resolve(name, arity) {
                    let dates = if matches!(name, "ACCRINT" | "PRICEMAT" | "YIELDMAT") {
                        3
                    } else {
                        2
                    };
                    return Some(Self::Security(kernel, dates));
                }
                Self::Numeric(
                    super::distributions::resolve(name, arity)
                        .or_else(|| super::financial::resolve(name, arity))?,
                )
            }
        })
    }

    pub(super) fn evaluate(self, args: &[Value]) -> Result<Value> {
        let mut numbers = [0.; 8];
        for (i, (dst, arg)) in numbers.iter_mut().zip(args).enumerate() {
            *dst = match arg {
                Value::Text(_) if matches!(self,Self::Security(_,dates) if i<dates) => {
                    super::dates::financial_date(arg)?
                }
                Value::Text(s) if s.trim().is_empty() => 0.,
                _ => arg.number()?,
            };
        }
        self.apply(&numbers[..args.len()])
            .map(Value::Number)
            .map_err(Into::into)
    }

    pub(crate) fn apply(self, args: &[f64]) -> std::result::Result<f64, &'static str> {
        if args.iter().any(|n| !n.is_finite()) {
            return Err("#VALUE!");
        }
        let optional = |i| args.get(i).copied().unwrap_or(0.);
        let x = args[0];
        Ok(match self {
            Self::Numeric(function) | Self::Security(function, _) => function(args)?,
            Self::Unary(function) => function(x),
            Self::Log => {
                let base = args.get(1).copied().unwrap_or(10.);
                if x <= 0. || base <= 0. {
                    return Err("#NUM!");
                }
                if base == 1. {
                    return Err("#DIV/0!");
                }
                x.log(base)
            }
            Self::Annuity(CashFlow::Present) if x == -1. && args[1] > 0. => return Err("#DIV/0!"),
            Self::Annuity(CashFlow::Payment) | Self::Interest | Self::Principal | Self::Periods
                if x <= -1. =>
            {
                return Err("#NUM!");
            }
            Self::Annuity(kind) => {
                Annuity::new(x, args[1], optional(4)).value(kind, args[2], optional(3))
            }
            Self::Interest | Self::Principal => {
                let (period, periods, pv) = (args[1], args[2], args[3]);
                if period < 1. || period > periods {
                    return Err("#NUM!");
                }
                let due = optional(5);
                let payment =
                    Annuity::new(x, periods, due).value(CashFlow::Payment, pv, optional(4));
                let interest = if due != 0. && period == 1. {
                    0.
                } else {
                    let balance =
                        Annuity::new(x, period - 1., due).value(CashFlow::Future, payment, pv);
                    balance * x / (1. + x * due)
                };
                if matches!(self, Self::Interest) {
                    interest
                } else {
                    payment - interest
                }
            }
            Self::StraightLineInterest => args[3] * x * (args[1] / args[2] - 1.),
            Self::Periods => {
                let (payment, pv, fv) = (args[1], args[2], optional(3));
                if x == 0. {
                    -(pv + fv) / payment
                } else {
                    let adjusted = payment * (1. + x * optional(4));
                    ((adjusted - fv * x) / (adjusted + pv * x)).ln() / x.ln_1p()
                }
            }
            Self::Normal | Self::Standardize => {
                let sd = args[2];
                if sd <= 0. {
                    return Err("#NUM!");
                }
                let z = (x - args[1]) / sd;
                if matches!(self, Self::Standardize) {
                    z
                } else {
                    normal(z, sd, args[3])
                }
            }
            Self::StandardNormal => normal(x, 1., args.get(1).copied().unwrap_or(1.)),
            Self::Erf => match args.get(1) {
                Some(&upper) => libm::erf(upper) - libm::erf(x),
                None => libm::erf(x),
            },
        })
    }
}
