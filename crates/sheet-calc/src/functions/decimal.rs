//! Round decimal inputs by dividing integer coefficients. Only the final
//! result is converted back to binary, so 1.005 and its two adjacent f64
//! values have distinct, reproducible rounding decisions.
use super::scalar::NumericResult;

#[derive(Clone, Copy)]
enum Direction {
    TowardZero,
    AwayFromZero,
    Nearest,
}

impl Direction {
    fn increment(self, remainder: u128, unit: u128) -> bool {
        match self {
            Self::TowardZero => false,
            Self::AwayFromZero => remainder != 0,
            Self::Nearest => remainder >= unit - remainder,
        }
    }
}

// Positive, finite magnitudes. A shortest f64 representation has at most
// 17 significant digits. Normalize trailing zeros before aligning scales.
struct Decimal {
    coefficient: u128,
    exponent: i32,
}

impl Decimal {
    fn from_float(n: f64) -> Self {
        let mut buffer = ryu_js::Buffer::new();
        let repr = buffer.format_finite(n);
        let (digits, mut exponent) = match repr.split_once('e') {
            Some((digits, e)) => (digits, e.parse::<i32>().expect("finite decimal exponent")),
            None => (repr, 0),
        };
        let mut coefficient = 0u128;
        for (i, c) in digits.bytes().enumerate() {
            if c == b'.' {
                exponent -= (digits.len() - i - 1) as i32;
            } else {
                coefficient = coefficient * 10 + u128::from(c - b'0');
            }
        }
        while coefficient != 0 && coefficient.is_multiple_of(10) {
            coefficient /= 10;
            exponent += 1;
        }
        Self {
            coefficient,
            exponent,
        }
    }

    fn value(&self) -> f64 {
        if self.coefficient <= 1 << 53 && self.exponent.abs() <= 15 {
            let factor = 10u64.pow(self.exponent.unsigned_abs()) as f64;
            if self.exponent < 0 {
                self.coefficient as f64 / factor
            } else {
                self.coefficient as f64 * factor
            }
        } else {
            format!("{}e{}", self.coefficient, self.exponent)
                .parse()
                .expect("decimal value")
        }
    }

    fn snap(&self, n: f64, direction: Direction) -> f64 {
        if n == 0. {
            return n;
        }
        let input = Self::from_float(n.abs());
        let exponent = self.exponent.min(input.exponent);
        let align = |d: &Self| {
            10u128
                .checked_pow((d.exponent - exponent) as u32)?
                .checked_mul(d.coefficient)
        };
        // If the larger coefficient cannot fit, the two magnitudes are
        // separated by more than the precision of any f64.
        let Some(amount) = align(&input) else {
            return n;
        };
        let Some(unit) = align(self) else {
            return if matches!(direction, Direction::AwayFromZero) {
                self.value().copysign(n)
            } else {
                0.
            };
        };
        let remainder = amount % unit;
        if remainder == 0 {
            return n;
        }
        let lower = amount - remainder;
        let coefficient = if direction.increment(remainder, unit) {
            let Some(next) = lower.checked_add(unit) else {
                return n;
            };
            next
        } else {
            lower
        };
        Self {
            coefficient,
            exponent,
        }
        .value()
        .copysign(n)
    }
}

pub(crate) fn round(name: &str, n: f64, places: f64) -> Option<f64> {
    if !n.is_finite() || !places.is_finite() {
        return None;
    }
    let digits = places.trunc().clamp(-400., 400.) as i32;
    let direction = match name {
        "ROUNDUP" => Direction::AwayFromZero,
        "ROUNDDOWN" => Direction::TowardZero,
        _ => Direction::Nearest,
    };
    // In this range both the scale and the rounded integer are exactly
    // representable. Use the fast path only if the entire error interval
    // fits strictly on the same side of the rounding boundary.
    if digits.unsigned_abs() <= 15 {
        let scale = 10u64.pow(digits.unsigned_abs()) as f64;
        let x = if digits >= 0 {
            n.abs() * scale
        } else {
            n.abs() / scale
        };
        let fraction = x.fract();
        let distance = match direction {
            Direction::Nearest => (fraction - 0.5).abs(),
            _ => fraction.min(1. - fraction),
        };
        if x.is_normal() && distance > x * f64::EPSILON * 2. {
            let whole = match direction {
                Direction::TowardZero => x.floor(),
                Direction::AwayFromZero => x.ceil(),
                Direction::Nearest => x.round(),
            };
            let result = if digits >= 0 {
                whole / scale
            } else {
                whole * scale
            };
            return Some(result.copysign(n));
        }
    }
    Some(
        Decimal {
            coefficient: 1,
            exponent: -digits,
        }
        .snap(n, direction),
    )
}

#[derive(Clone, Copy)]
pub(super) enum Multiple {
    Ceiling,
    Floor,
    CeilingMath,
    FloorMath,
}

impl Multiple {
    pub(super) fn apply(self, args: &[f64]) -> NumericResult {
        let n = args[0];
        let step = args.get(1).copied().unwrap_or(1.);
        if step == 0. || n == 0. {
            return Ok(0.);
        }
        // Legacy functions take their direction from the sign of the
        // significance. The newer variants use a magnitude and optional mode.
        let reverse = match self {
            Self::Ceiling | Self::Floor => {
                if n > 0. && step < 0. {
                    return Err("#NUM!");
                }
                step < 0.
            }
            Self::CeilingMath | Self::FloorMath => args.get(2).is_some_and(|x| *x != 0.),
        };
        let up = matches!(self, Self::Ceiling | Self::CeilingMath);
        let toward = if n < 0. && !reverse { up } else { !up };
        if step.abs() == 1. {
            return Ok(if toward {
                n.trunc()
            } else {
                n.abs().ceil().copysign(n)
            });
        }
        let direction = if toward {
            Direction::TowardZero
        } else {
            Direction::AwayFromZero
        };
        Ok(Decimal::from_float(step.abs()).snap(n, direction))
    }
}

pub(super) fn nearest(args: &[f64]) -> NumericResult {
    let (n, step) = (args[0], args[1]);
    if step == 0. || n == 0. {
        return Ok(0.);
    }
    if n.is_sign_negative() != step.is_sign_negative() {
        return Err("#NUM!");
    }
    Ok(Decimal::from_float(step.abs()).snap(n, Direction::Nearest))
}
