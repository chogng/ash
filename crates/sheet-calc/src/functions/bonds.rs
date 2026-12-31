//! Excel security functions. Coupon boundaries are always derived from
//! maturity, so February cannot shift the subsequent August coupon.
use super::dates::month_length;
use super::dates::parts;
use super::dates::serial;
use super::scalar::Kernel;
use super::scalar::NumericResult;

const NUM: &str = "#NUM!";

fn date(n: f64) -> Result<i32, &'static str> {
    (0.0..2958466.).contains(&n).then_some(n as i32).ok_or(NUM)
}

fn basis(a: &[f64], index: usize) -> Result<i32, &'static str> {
    let n = a.get(index).copied().unwrap_or(0.) as i32;
    (0..=4).contains(&n).then_some(n).ok_or(NUM)
}

fn frequency(n: f64) -> Result<i32, &'static str> {
    match n as i32 {
        f @ (1 | 2 | 4) => Ok(f),
        _ => Err(NUM),
    }
}

fn interval(a: &[f64]) -> Result<(i32, i32), &'static str> {
    let (s, m) = (date(a[0])?, date(a[1])?);
    if s >= m {
        return Err(NUM);
    }
    Ok((s, m))
}

fn shift(anchor: i32, months: i32) -> i32 {
    let (y, m, d) = parts(anchor);
    let target = m as i32 + months;
    let year = y + target.div_euclid(12);
    let month = target.rem_euclid(12) as usize;
    let last = month_length(year, month);
    serial(
        year,
        month,
        if d == month_length(y, m) {
            last
        } else {
            d.min(last)
        },
    )
}

pub(super) fn days(start: i32, end: i32, basis: i32) -> f64 {
    if !matches!(basis, 0 | 4) {
        return f64::from(end - start);
    }
    let (y, m, d) = parts(start);
    let (yy, mm, dd) = parts(end);
    let feb = basis == 0 && m == 1 && d == month_length(y, m);
    let first = if feb { 30 } else { d.min(30) };
    let last = if feb && mm == 1 && dd == month_length(yy, mm) {
        30
    } else if first == 30 || basis == 4 {
        dd.min(30)
    } else {
        dd
    };
    f64::from((yy - y) * 360 + (mm as i32 - m as i32) * 30 + last - first)
}

pub(super) fn year_days(start: i32, end: i32, basis: i32) -> f64 {
    match basis {
        1 => {
            let (y, m, d) = parts(start);
            let (yy, mm, dd) = parts(end);
            if yy == y {
                return f64::from(337 + month_length(y, 1));
            }
            if yy == y + 1 && (mm, dd) <= (m, d) {
                let leap = (month_length(y, 1) == 29 && m <= 1)
                    || (month_length(yy, 1) == 29 && (mm, dd) >= (1, 29));
                return 365. + f64::from(leap);
            }
            f64::from(serial(yy + 1, 0, 1) - serial(y, 0, 1)) / f64::from(yy - y + 1)
        }
        3 => 365.,
        _ => 360.,
    }
}

struct Coupons {
    previous: i32,
    next: i32,
    count: i32,
    elapsed: f64,
    remaining: f64,
    period: f64,
    frequency: f64,
}

impl Coupons {
    fn new(settle: i32, maturity: i32, freq: i32, basis: i32) -> Self {
        let step = 12 / freq;
        let (y, m, _) = parts(settle);
        let (yy, mm, _) = parts(maturity);
        let mut count = ((yy - y) * 12 + mm as i32 - m as i32).div_euclid(step);
        if shift(maturity, -step * count) > settle {
            count += 1;
        }
        // Excel clips coupon schedules at the workbook epoch.
        let previous = shift(maturity, -step * count).max(0);
        let next = shift(maturity, step * (1 - count));
        let elapsed = days(previous, settle, basis);
        let frequency = f64::from(freq);
        let period = if basis == 1 {
            f64::from(next - previous)
        } else {
            year_days(previous, next, basis) / frequency
        };
        let remaining = if previous > 0 && matches!(basis, 0 | 4) {
            period - elapsed
        } else {
            f64::from(next - settle)
        };
        Self {
            previous,
            next,
            count,
            elapsed,
            remaining,
            period,
            frequency,
        }
    }

    fn price(&self, coupon: f64, yield_rate: f64, redemption: f64) -> f64 {
        let r = yield_rate / self.frequency;
        let t = self.remaining / self.period;
        let accrued = coupon * self.elapsed / self.period;
        if self.count == 1 {
            return (redemption + coupon) / (1. + t * r) - accrued;
        }
        // Sum the geometric series in constant time, including at par.
        let n = f64::from(self.count);
        let annuity = if r == 0. {
            n
        } else {
            -(-n * r.ln_1p()).exp_m1() / r
        };
        (coupon * annuity + redemption * (1. + r).powi(-self.count)) * (1. + r).powf(1. - t)
            - accrued
    }

    fn yield_rate(&self, coupon: f64, price: f64, redemption: f64) -> NumericResult {
        let mut low = -self.frequency;
        let mut high = 1.;
        for _ in 0..64 {
            if self.price(coupon, high, redemption) <= price {
                break;
            }
            high *= 2.;
        }
        for _ in 0..80 {
            let mid = (low + high) / 2.;
            if self.price(coupon, mid, redemption) > price {
                low = mid;
            } else {
                high = mid;
            }
        }
        let rate = (low + high) / 2.;
        if (self.price(coupon, rate, redemption) - price).abs() > 1e-8 * price {
            return Err(NUM);
        }
        Ok(rate)
    }

    fn duration(&self, coupon: f64, yield_rate: f64) -> f64 {
        let discount = 1. / (1. + yield_rate / self.frequency);
        let mut present = 100.;
        let mut weighted = 0.;
        for _ in 0..self.count {
            present += coupon;
            weighted = (weighted + present) * discount;
            present *= discount;
        }
        (weighted / present - 1. + self.remaining / self.period) / self.frequency
    }
}

fn coupon(a: &[f64]) -> Result<Coupons, &'static str> {
    let (s, m) = interval(a)?;
    Ok(Coupons::new(s, m, frequency(a[2])?, basis(a, 3)?))
}

// Pricing requires a full coupon schedule. Date-only coupon functions
// can still report a clipped period when the prior coupon predates the epoch.
fn full_schedule(c: Coupons) -> Result<Coupons, &'static str> {
    if c.previous == 0 { Err(NUM) } else { Ok(c) }
}

fn bond(a: &[f64], kind: &str) -> NumericResult {
    let (s, m) = interval(a)?;
    let duration = matches!(kind, "DURATION" | "MDURATION");
    let i = if duration { 4 } else { 5 };
    let c = full_schedule(Coupons::new(s, m, frequency(a[i])?, basis(a, i + 1)?))?;
    if a[2] < 0. || a[3] < 0. || (!duration && a[4] <= 0.) {
        return Err(NUM);
    }
    let payment = 100. * a[2] / c.frequency;
    Ok(match kind {
        "PRICE" => c.price(payment, a[3], a[4]),
        "YIELD" if a[3] > 0. => c.yield_rate(payment, a[3], a[4])?,
        "YIELD" => return Err(NUM),
        "DURATION" => c.duration(payment, a[3]),
        _ => c.duration(payment, a[3]) / (1. + a[3] / c.frequency),
    })
}

fn discounted(a: &[f64], kind: &str) -> NumericResult {
    let (s, m) = interval(a)?;
    let b = basis(a, 4)?;
    let t = days(s, m, b) / year_days(s, m, b);
    let (x, y) = (a[2], a[3]);
    if x <= 0. || y <= 0. {
        return Err(NUM);
    }
    Ok(match kind {
        "ACCRINTM" => x * y * t,
        "DISC" => (1. - x / y) / t,
        "PRICEDISC" => y * (1. - x * t),
        "RECEIVED" if y * t >= 1. => return Err(NUM),
        "RECEIVED" => x / (1. - y * t),
        _ => (y / x - 1.) / t,
    })
}

fn maturity(a: &[f64], price: bool) -> NumericResult {
    let (s, m) = interval(a)?;
    let issue = date(a[2])?;
    if issue >= s || a[3] < 0. || a[4] < 0. || (!price && a[4] == 0.) {
        return Err(NUM);
    }
    let b = basis(a, 5)?;
    let year = year_days(s, m, b);
    let t = days(s, m, b) / year;
    let interest = 100. * a[3] / year;
    let face = 100. + interest * days(issue, m, b);
    let accrued = interest * days(issue, s, b);
    Ok(if price {
        face / (1. + a[4] * t) - accrued
    } else {
        (face / (a[4] + accrued) - 1.) / t
    })
}

fn accrued(a: &[f64]) -> NumericResult {
    let (issue, first, settle) = (date(a[0])?, date(a[1])?, date(a[2])?);
    let (freq, b) = (frequency(a[5])?, basis(a, 6)?);
    if issue == 0 || issue >= settle || first <= issue || a[3] <= 0. || a[4] <= 0. {
        return Err(NUM);
    }
    let start = if a.get(7) == Some(&0.) && settle > first {
        first
    } else {
        issue
    };
    let fraction = if b == 1 {
        // Actual/actual apportions each stub to its own coupon period.
        let left = Coupons::new(start, first, freq, b);
        let right = Coupons::new(settle, first, freq, b);
        (f64::from(left.count - right.count) + right.elapsed / right.period
            - left.elapsed / left.period)
            / f64::from(freq)
    } else {
        days(start, settle, b) / year_days(start, settle, b)
    };
    Ok(a[3] * a[4] * fraction)
}

fn bill(a: &[f64], kind: &str) -> NumericResult {
    let (s, m) = interval(a)?;
    let value = a[2];
    if value <= 0. || m > shift(s, 12) {
        return Err(NUM);
    }
    let days = f64::from(m - s);
    let discount = days * value / 360.;
    Ok(match kind {
        "TBILLYIELD" => (100. - value) * 360. / value / days,
        _ if discount >= 1. => return Err(NUM),
        "TBILLPRICE" => 100. * (1. - discount),
        _ => 365. * value / (360. - days * value),
    })
}

pub(super) fn resolve(name: &str, arity: usize) -> Option<Kernel> {
    Some(match (name, arity) {
        ("ACCRINT", 6..=8) => accrued,
        ("ACCRINTM", 4..=5) => |a| discounted(a, "ACCRINTM"),
        ("COUPDAYBS", 3..=4) => |a| Ok(coupon(a)?.elapsed),
        ("COUPDAYS", 3..=4) => |a| Ok(coupon(a)?.period),
        ("COUPDAYSNC", 3..=4) => |a| Ok(coupon(a)?.remaining),
        ("COUPNCD", 3..=4) => |a| Ok(f64::from(coupon(a)?.next)),
        ("COUPNUM", 3..=4) => |a| Ok(f64::from(full_schedule(coupon(a)?)?.count)),
        ("COUPPCD", 3..=4) => |a| Ok(f64::from(coupon(a)?.previous)),
        ("DURATION", 5..=6) => |a| bond(a, "DURATION"),
        ("MDURATION", 5..=6) => |a| bond(a, "MDURATION"),
        ("PRICE", 6..=7) => |a| bond(a, "PRICE"),
        ("YIELD", 6..=7) => |a| bond(a, "YIELD"),
        ("PRICEMAT", 5..=6) => |a| maturity(a, true),
        ("YIELDMAT", 5..=6) => |a| maturity(a, false),
        ("DISC", 4..=5) => |a| discounted(a, "DISC"),
        ("PRICEDISC", 4..=5) => |a| discounted(a, "PRICEDISC"),
        ("INTRATE" | "YIELDDISC", 4..=5) => |a| discounted(a, "INTRATE"),
        ("RECEIVED", 4..=5) => |a| discounted(a, "RECEIVED"),
        ("TBILLEQ", 3) => |a| bill(a, "TBILLEQ"),
        ("TBILLPRICE", 3) => |a| bill(a, "TBILLPRICE"),
        ("TBILLYIELD", 3) => |a| bill(a, "TBILLYIELD"),
        _ => return None,
    })
}
