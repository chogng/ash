//! Excel uses scales for Gamma and several legacy names denote right tails.
//! Validate domains before calling statrs (inverse_cdf panics outside [0, 1]).
use super::scalar::Kernel;
use super::scalar::NumericResult;
use statrs::distribution::Beta;
use statrs::distribution::Binomial;
use statrs::distribution::ChiSquared;
use statrs::distribution::Continuous;
use statrs::distribution::ContinuousCDF;
use statrs::distribution::Discrete;
use statrs::distribution::DiscreteCDF;
use statrs::distribution::Exp;
use statrs::distribution::FisherSnedecor;
use statrs::distribution::Gamma;
use statrs::distribution::Hypergeometric;
use statrs::distribution::NegativeBinomial;
use statrs::distribution::Normal;
use statrs::distribution::Poisson;
use statrs::distribution::StudentsT;
use statrs::distribution::Weibull;
use statrs::function::factorial::factorial;
use std::f64::consts::PI;

const NUM: &str = "#NUM!";

fn probability(x: f64) -> NumericResult {
    (0.0..=1.0).contains(&x).then_some(x).ok_or(NUM)
}

fn positive(x: f64) -> NumericResult {
    (x > 0.).then_some(x).ok_or(NUM)
}

fn count(x: f64) -> Result<u64, &'static str> {
    (0.0..=10_000.).contains(&x).then_some(x as u64).ok_or(NUM)
}

fn density(
    d: impl ContinuousCDF<f64, f64> + Continuous<f64, f64>,
    x: f64,
    cumulative: f64,
) -> NumericResult {
    if x < 0. {
        return Err(NUM);
    }
    Ok(if cumulative != 0. { d.cdf(x) } else { d.pdf(x) })
}

fn mass(
    d: impl DiscreteCDF<u64, f64> + Discrete<u64, f64>,
    x: u64,
    cumulative: f64,
) -> NumericResult {
    Ok(if cumulative != 0. { d.cdf(x) } else { d.pmf(x) })
}

// For the beta family the library inverse can retry indefinitely if the
// Newton step overflows. Bisect the ordered positive floats instead. At most
// 63 evaluations cover even subnormal probabilities without losing the tail.
fn quantile(max: f64, residual: impl Fn(f64) -> f64) -> NumericResult {
    let (mut lo, mut hi) = (0u64, max.to_bits());
    while lo + 1 < hi {
        let mid = lo.midpoint(hi);
        let value = residual(f64::from_bits(mid));
        if value.is_nan() {
            return Err(NUM);
        }
        if value < 0. {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    Ok(f64::from_bits(hi))
}

fn beta(a: &[f64], inverse: bool) -> NumericResult {
    let d = Beta::new(a[1], a[2]).map_err(|_| NUM)?;
    let bounds = &a[if inverse { 3 } else { 4 }..];
    let low = bounds.first().copied().unwrap_or(0.);
    let width = positive(bounds.get(1).copied().unwrap_or(1.) - low)?;
    let p = probability(if inverse { a[0] } else { (a[0] - low) / width })?;
    let symmetric = a[1] == a[2] && p == 0.5;
    if inverse {
        if p == 0. || p == 1. {
            return Err(NUM);
        }
        return Ok(low
            + width
                * if symmetric {
                    p
                } else {
                    quantile(1., |x| d.cdf(x) - p)?
                });
    }
    if a.get(3) == Some(&0.) {
        // Small integral shapes have exact factorials. The Lanczos
        // approximation otherwise shifts even the displayed midpoint.
        if a[1].fract() == 0. && a[2].fract() == 0. && a[1] + a[2] <= 23. {
            let (m, n) = (a[1] as u64 - 1, a[2] as u64 - 1);
            let scale = factorial(m + n + 1) / (factorial(m) * factorial(n));
            return Ok(scale * p.powi(m as i32) * (1. - p).powi(n as i32) / width);
        }
        return Ok(d.pdf(p) / width);
    }
    Ok(if symmetric { 0.5 } else { d.cdf(p) })
}

fn binomial(a: &[f64]) -> NumericResult {
    let (k, n) = (count(a[0])?, count(a[1])?);
    if k > n {
        return Err(NUM);
    }
    mass(Binomial::new(a[2], n).map_err(|_| NUM)?, k, a[3])
}

fn binomial_range(a: &[f64]) -> NumericResult {
    let n = count(a[0])?;
    let d = Binomial::new(a[1], n).map_err(|_| NUM)?;
    let start = count(a[2])?;
    let end = count(a.get(3).copied().unwrap_or(a[2]))?;
    if start > end || end > n {
        return Err(NUM);
    }
    Ok(if start == end {
        d.pmf(start)
    } else if start == 0 {
        d.cdf(end)
    } else if start as f64 > a[1] * n as f64 {
        d.sf(start - 1) - d.sf(end)
    } else {
        d.cdf(end) - d.cdf(start - 1)
    })
}

fn binomial_inverse(a: &[f64]) -> NumericResult {
    let mut high = count(a[0])?;
    let d = Binomial::new(a[1], high).map_err(|_| NUM)?;
    let p = probability(a[2])?;
    let mut low = 0;
    while low < high {
        let mid = (low + high) / 2;
        if d.cdf(mid) < p {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    Ok(low as f64)
}

fn gamma(a: &[f64]) -> Result<Gamma, &'static str> {
    if a[1] > 100_000. || a[2] <= 0. {
        return Err(NUM);
    }
    // Scale x before entering statrs. A reciprocal scale could overflow
    // or send an infinite argument into the incomplete gamma routine.
    Gamma::new(a[1], 1.).map_err(|_| NUM)
}

fn chi(df: f64) -> Result<ChiSquared, &'static str> {
    if df > 100_000. {
        return Err(NUM);
    }
    ChiSquared::new(df.trunc()).map_err(|_| NUM)
}

fn chi_inverse_right(a: &[f64]) -> NumericResult {
    let p = positive(probability(a[0])?)?;
    let d = chi(a[1])?;
    if p >= 0.5 {
        return Ok(d.inverse_cdf(1. - p));
    }
    // Work with the survival probability itself even when 1-p rounds to 1.
    let mut low = 0.;
    let mut high = a[1];
    while d.sf(high) > p {
        high *= 2.;
    }
    for _ in 0..56 {
        let mid = (low + high) / 2.;
        if d.sf(mid) > p {
            low = mid;
        } else {
            high = mid;
        }
    }
    Ok(high)
}

fn fisher(a: &[f64]) -> Result<FisherSnedecor, &'static str> {
    if a[1] >= 1e10 || a[2] >= 1e10 {
        return Err(NUM);
    }
    FisherSnedecor::new(a[1].trunc(), a[2].trunc()).map_err(|_| NUM)
}

fn student(df: f64) -> Result<StudentsT, &'static str> {
    StudentsT::new(0., 1., df.trunc()).map_err(|_| NUM)
}

fn student_cdf(x: f64, df: f64) -> NumericResult {
    let d = student(df)?;
    let df = df.trunc();
    if df > 32. || x.abs() > 8. {
        return Ok(d.cdf(x));
    }
    // For small integer df integrate cos(theta)^(df-1) by parts.
    // This also avoids cancellation in df/(df+x*x) near the median.
    let root = df.sqrt();
    let cos2 = df / (df + x * x);
    let sin = x / (df + x * x).sqrt();
    let odd = df as usize % 2 == 1;
    let (mut sum, mut weight, mut k) = if odd {
        (0.5 + (x / root).atan() / PI, cos2.sqrt() / PI, 1.)
    } else {
        (0.5 + sin / 2., cos2 / 2., 2.)
    };
    while k < df {
        sum += sin * weight / k;
        weight *= (k + 1.) / k * cos2;
        k += 2.;
    }
    Ok(if sum < 1e-5 { d.cdf(x) } else { sum.min(1.) })
}

fn student_inverse(p: f64, df: f64) -> NumericResult {
    let d = student(df)?;
    probability(p)?;
    if p == 0. || p == 1. {
        return Err(NUM);
    }
    if p == 0.5 {
        return Ok(0.);
    }
    let tail = p.min(1. - p);
    let x = quantile(f64::INFINITY, |x| tail - d.sf(x))?;
    Ok(x.copysign(p - 0.5))
}

fn confidence(a: &[f64], t: bool) -> NumericResult {
    let n = positive(a[2].trunc())?;
    let alpha = probability(a[0])?;
    if alpha == 0. || alpha == 1. {
        return Err(NUM);
    }
    let quantile = if t {
        if n == 1. {
            return Err("#DIV/0!");
        }
        student_inverse(alpha / 2., n - 1.)?
    } else {
        Normal::standard().inverse_cdf(alpha / 2.)
    };
    Ok(-quantile * positive(a[1])? / n.sqrt())
}

pub(super) fn resolve(name: &str, arity: usize) -> Option<Kernel> {
    Some(match (name, arity) {
        ("BETA.DIST", 4..=6) => |a| beta(a, false),
        ("BETADIST", 3..=5) => |a| {
            let mut args = [a[0], a[1], a[2], 1., 0., 1.];
            args[4..a.len() + 1].copy_from_slice(&a[3..]);
            beta(&args, false)
        },
        ("BETA.INV" | "BETAINV", 3..=5) => |a| beta(a, true),
        ("BINOM.DIST" | "BINOMDIST", 4) => binomial,
        ("BINOM.DIST.RANGE", 3..=4) => binomial_range,
        ("BINOM.INV" | "CRITBINOM", 3) => binomial_inverse,
        ("CHISQ.DIST", 3) => |a| density(chi(a[1])?, a[0], a[2]),
        ("CHISQ.DIST.RT" | "CHIDIST", 2) => |a| {
            if a[0] < 0. {
                return Err(NUM);
            }
            Ok(chi(a[1])?.sf(a[0]))
        },
        ("CHISQ.INV", 2) => |a| Ok(chi(a[1])?.inverse_cdf(probability(a[0])?)),
        ("CHISQ.INV.RT" | "CHIINV", 2) => chi_inverse_right,
        ("CONFIDENCE.NORM" | "CONFIDENCE", 3) => |a| confidence(a, false),
        ("CONFIDENCE.T", 3) => |a| confidence(a, true),
        ("EXPON.DIST" | "EXPONDIST", 3) => {
            |a| density(Exp::new(a[1]).map_err(|_| NUM)?, a[0], a[2])
        }
        ("F.DIST", 4) => |a| density(fisher(a)?, a[0], a[3]),
        ("F.DIST.RT" | "FDIST", 3) => |a| {
            if a[0] < 0. {
                return Err(NUM);
            }
            Ok(fisher(&[0., a[2], a[1]])?.cdf(1. / a[0]))
        },
        ("F.INV", 3) => |a| {
            let d = fisher(a)?;
            let p = probability(a[0])?;
            if p == 0. {
                return Ok(0.);
            }
            if p == 1. {
                return Err(NUM);
            }
            quantile(1e290, |x| d.cdf(x) - p)
        },
        ("F.INV.RT" | "FINV", 3) => |a| {
            let d = fisher(&[0., a[2], a[1]])?;
            let p = positive(probability(a[0])?)?;
            if p == 1. {
                return Ok(0.);
            }
            Ok(1. / quantile(1e290, |x| d.cdf(x) - p)?)
        },
        ("GAMMA", 1) => |a| {
            if a[0] <= 0. && a[0].fract() == 0. {
                return Err(NUM);
            }
            Ok(libm::tgamma(a[0]))
        },
        ("GAMMALN" | "GAMMALN.PRECISE", 1) => |a| Ok(libm::lgamma(positive(a[0])?)),
        ("GAMMA.DIST" | "GAMMADIST", 4) => |a| {
            let d = gamma(a)?;
            if a[0] < 0. {
                return Err(NUM);
            }
            let x = a[0] / a[2];
            Ok(if a[3] != 0. {
                d.cdf(x)
            } else {
                d.pdf(x) / a[2]
            })
        },
        ("GAMMA.INV" | "GAMMAINV", 3) => |a| Ok(a[2] * gamma(a)?.inverse_cdf(probability(a[0])?)),
        ("HYPGEOM.DIST", 5) | ("HYPGEOMDIST", 4) => |a| {
            let (x, sample, successes, n) =
                (count(a[0])?, count(a[1])?, count(a[2])?, count(a[3])?);
            if sample == 0
                || successes == 0
                || x > sample.min(successes)
                || x + n < sample + successes
            {
                return Err(NUM);
            }
            mass(
                Hypergeometric::new(n, successes, sample).map_err(|_| NUM)?,
                x,
                a.get(4).copied().unwrap_or(0.),
            )
        },
        ("NEGBINOM.DIST", 4) | ("NEGBINOMDIST", 3) => |a| {
            let (x, n, p) = (
                count(a[0])?,
                positive(count(a[1])? as f64)?,
                probability(a[2])?,
            );
            let c = a.get(3).copied().unwrap_or(0.);
            if p == 0. || p == 1. {
                return Ok(p * f64::from(c != 0. || x == 0));
            }
            mass(NegativeBinomial::new(n, p).map_err(|_| NUM)?, x, c)
        },
        ("LOGNORM.DIST", 4) | ("LOGNORMDIST", 3) => |a| {
            let x = positive(a[0])?;
            let d = Normal::new(a[1], a[2]).map_err(|_| NUM)?;
            Ok(if a.get(3) == Some(&0.) {
                d.pdf(x.ln()) / x
            } else {
                d.cdf(x.ln())
            })
        },
        ("LOGNORM.INV" | "LOGINV", 3) => |a| Ok(normal_inverse(a)?.exp()),
        ("NORM.INV" | "NORMINV", 3) => normal_inverse,
        ("NORM.S.INV" | "NORMSINV", 1) => |a| normal_inverse(&[a[0], 0., 1.]),
        ("POISSON.DIST" | "POISSON", 3) => |a| {
            let x = count(a[0])?;
            if a[1] == 0. {
                return Ok(f64::from(x == 0 || a[2] != 0.));
            }
            mass(Poisson::new(a[1]).map_err(|_| NUM)?, x, a[2])
        },
        ("T.DIST", 3) => |a| {
            if a[2] != 0. {
                student_cdf(a[0], a[1])
            } else {
                Ok(student(a[1])?.pdf(a[0]))
            }
        },
        ("T.DIST.RT", 2) => |a| student_cdf(-a[0], a[1]),
        ("T.DIST.2T", 2) | ("TDIST", 3) => |a| {
            let tails = a.get(2).copied().unwrap_or(2.).trunc();
            if a[0] < 0. || !matches!(tails, 1. | 2.) {
                return Err(NUM);
            }
            Ok(tails * student_cdf(-a[0], a[1])?)
        },
        ("T.INV", 2) => |a| student_inverse(a[0], a[1]),
        ("T.INV.2T" | "TINV", 2) => |a| Ok(-student_inverse(probability(a[0])? / 2., a[1])?),
        ("WEIBULL.DIST" | "WEIBULL", 4) => {
            |a| density(Weibull::new(a[1], a[2]).map_err(|_| NUM)?, a[0], a[3])
        }
        _ => return None,
    })
}

fn normal_inverse(a: &[f64]) -> NumericResult {
    let p = probability(a[0])?;
    if p == 0. || p == 1. {
        return Err(NUM);
    }
    Ok(Normal::new(a[1], a[2]).map_err(|_| NUM)?.inverse_cdf(p))
}
