use crate::Functions;
use crate::Result;
use crate::Value;
#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
use crate::Value::Number;
use std::collections::HashSet;

const MONTHS: [i32; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

// One cumulative calendar for both directions. Excel inserts an extra leap
// day in 1900, including it in all later year starts and February's length.
fn days_before(year: i32) -> i32 {
    let y = year - 1;
    365 * y + y / 4 - y / 100 + y / 400 + i32::from(y >= 1900)
}

pub(super) fn month_length(year: i32, index: usize) -> i32 {
    MONTHS[index] + i32::from(index == 1 && days_before(year + 1) - days_before(year) == 366)
}

pub(super) fn serial(year: i32, month: usize, day: i32) -> i32 {
    let days = days_before(year) + (0..month).map(|i| month_length(year, i)).sum::<i32>() + day;
    days - days_before(1900)
}

// Dates normally arrive as worksheet serials. Also accept year-first dates
// and US month/day/year text in cash-flow ranges and security functions.
pub(super) fn financial_date(value: &Value) -> crate::Result<f64> {
    let Value::Text(text) = value else {
        return value.number();
    };
    if let Ok(n) = value.number() {
        return Ok(n);
    }
    let mut parts = text.trim().split(['-', '/']);
    let mut read = || {
        parts
            .next()
            .and_then(|s| s.parse::<i32>().ok())
            .ok_or("#VALUE!")
    };
    let (a, b, c) = (read()?, read()?, read()?);
    let (year, month, day) = if a >= 1900 { (a, b, c) } else { (c, a, b) };
    if parts.next().is_some()
        || !(1900..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=month_length(year, month as usize - 1)).contains(&day)
    {
        return Err("#VALUE!".into());
    }
    Ok(f64::from(serial(year, month as usize - 1, day)))
}

pub(super) fn parts(value: i32) -> (i32, usize, i32) {
    let absolute = days_before(1900) + value - 1;
    // Estimate from the Gregorian 400-year cycle, then find the enclosing
    // year by the same boundaries used in serial().
    let mut year = absolute * 400 / 146097 + 1;
    while days_before(year) > absolute {
        year -= 1;
    }
    while days_before(year + 1) <= absolute {
        year += 1;
    }
    let mut remaining = absolute - days_before(year);
    let mut index = 0;
    while remaining >= month_length(year, index) {
        remaining -= month_length(year, index);
        index += 1;
    }
    (year, index, remaining + 1)
}

const NUM: &str = "#NUM!";
const VALUE: &str = "#VALUE!";
const END: i32 = 2_958_466;

fn checked(day: i32) -> Result<i32> {
    if (0..END).contains(&day) {
        Ok(day)
    } else {
        Err(NUM.into())
    }
}

fn time(text: &str) -> Option<f64> {
    let mut fields = text.trim().split(':');
    let hour = fields.next()?.parse::<u32>().ok()?;
    let minute = fields.next()?.parse::<u32>().ok()?;
    let second = fields.next().unwrap_or("0").parse::<f64>().ok()?;
    if fields.next().is_some() || hour >= 24 || minute >= 60 || !(0.0..60.).contains(&second) {
        return None;
    }
    Some((f64::from(hour * 3600 + minute * 60) + second) / 86400.)
}

fn read(host: &dyn Functions, v: &Value) -> Result<f64> {
    let n = match financial_date(v) {
        Ok(n) => n,
        Err(_) if let Value::Text(text) = v => {
            if let Some(t) = time(text) {
                t
            } else {
                host.call("parseDate", std::slice::from_ref(v))?.number()?
            }
        }
        Err(e) => return Err(e),
    };
    if !(0.0..f64::from(END)).contains(&n) {
        return Err(NUM.into());
    }
    Ok(n)
}

fn day_of_week(n: i32) -> usize {
    (n + 5).rem_euclid(7) as usize
}

fn week(n: i32, code: i32, weekday: bool) -> Result<i32> {
    if code == 21 && !weekday {
        let thursday = n + 3 - day_of_week(n) as i32;
        let first = serial(parts(thursday).0, 0, 1);
        return Ok(1 + (thursday - first).div_euclid(7));
    }
    let start = match code {
        1 => 6,
        2 => 0,
        3 if weekday => 0,
        11..=17 => code - 11,
        _ => return Err(NUM.into()),
    };
    let offset = |day| (day_of_week(day) as i32 - start).rem_euclid(7);
    if weekday {
        return Ok(offset(n) + i32::from(code != 3));
    }
    let first = serial(parts(n).0, 0, 1);
    Ok(1 + (n - first + offset(first)).div_euclid(7))
}

fn weekend(input: Option<&Value>) -> Result<[bool; 7]> {
    if let Some(Value::Text(s)) = input
        && s.len() == 7
    {
        if !s.bytes().all(|b| matches!(b, b'0' | b'1')) {
            return Err(VALUE.into());
        }
        return Ok(std::array::from_fn(|i| s.as_bytes()[i] == b'1'));
    }
    let code = input.map(Value::number).transpose()?.unwrap_or(1.);
    if code.fract() != 0. || !matches!(code as i32,1..=7|11..=17) {
        return Err(NUM.into());
    }
    let code = code as usize;
    let first = (code + if code < 10 { 4 } else { 2 }) % 7;
    Ok(std::array::from_fn(|i| {
        i == first || code < 10 && i == (first + 1) % 7
    }))
}

fn business(host: &dyn Functions, name: &str, args: &[Value], start: i32) -> Result<i32> {
    let intl = name.ends_with(".INTL");
    let advance = name.starts_with("WORKDAY");
    let weekend = weekend(if intl { args.get(2) } else { None })?;
    let per_week = weekend.iter().filter(|&&day| !day).count() as i32;
    if per_week == 0 {
        return if advance { Err(VALUE.into()) } else { Ok(0) };
    }
    let mut holidays = HashSet::new();
    if let Some(days) = args.get(2 + usize::from(intl)) {
        for v in days.cells() {
            if !v.blank() {
                let day = read(host, v)? as i32;
                if !weekend[day_of_week(day)] {
                    holidays.insert(day);
                }
            }
        }
    }
    if advance {
        let distance = args[1].number()?.trunc();
        if distance.abs() > f64::from(END) {
            return Err(NUM.into());
        }
        let mut left = distance.abs() as i32;
        let step = if distance < 0. { -1 } else { 1 };
        let mut current = start;
        if holidays.is_empty() && left > 0 {
            let weeks = (left - 1) / per_week;
            current = checked(current + weeks * 7 * step)?;
            left -= weeks * per_week;
        }
        while left > 0 {
            current = checked(current + step)?;
            if !weekend[day_of_week(current)] && !holidays.contains(&current) {
                left -= 1;
            }
        }
        return Ok(current);
    }
    let end = read(host, &args[1])? as i32;
    let (first, last) = (start.min(end), start.max(end));
    let count = last - first + 1;
    let mut total = count / 7 * per_week;
    for i in 0..count % 7 {
        total += i32::from(!weekend[day_of_week(first + i)]);
    }
    total -= holidays
        .iter()
        .filter(|&&n| n >= first && n <= last)
        .count() as i32;
    Ok(if start > end { -total } else { total })
}

fn shifted(y: i32, m: i32, day: i32) -> i32 {
    serial(y + m.div_euclid(12), m.rem_euclid(12) as usize, day)
}

fn difference(a: i32, b: i32, unit: &Value) -> Result<i32> {
    if a > b {
        return Err(NUM.into());
    }
    let (y, m, d) = parts(a);
    let (year, month, day) = parts(b);
    let months = (year - y) * 12 + month as i32 - m as i32 - i32::from(day < d);
    Ok(match unit.text().to_ascii_uppercase().as_str() {
        "Y" => months / 12,
        "M" => months,
        "YM" => months % 12,
        "D" => b - a,
        "YD" => b - serial(y + months / 12, m, d),
        "MD" => b - shifted(y, m as i32 + months, d),
        _ => return Err(NUM.into()),
    })
}

pub(super) fn calculate(host: &dyn Functions, name: &str, args: &[Value]) -> Result<f64> {
    let a = || args[0].number();
    let b = || args[1].number();
    let optional = |i, default| {
        args.get(i)
            .map(Value::number)
            .transpose()
            .map(|n| n.unwrap_or(default))
    };
    match name {
        "DATE" => {
            let (mut year, month, day) = (a()?.trunc(), b()?.trunc(), args[2].number()?.trunc());
            if !(0.0..10000.).contains(&year) || month.abs() > 120000. || day.abs() > f64::from(END)
            {
                return Err(NUM.into());
            }
            if year < 1900. {
                year += 1900.;
            }
            return checked(shifted(year as i32, month as i32 - 1, day as i32)).map(f64::from);
        }
        "TIME" => {
            let fields = [a()?.trunc(), b()?.trunc(), args[2].number()?.trunc()];
            let seconds = fields[0] * 3600. + fields[1] * 60. + fields[2];
            if seconds < 0. || fields.iter().any(|n| n.abs() > 32767.) {
                return Err(NUM.into());
            }
            return Ok(seconds % 86400. / 86400.);
        }
        "TO_DATE" => return a(),
        "EPOCHTODATE" => return Ok(a()? / (86400. * 1000f64.powf(optional(1, 1.)? - 1.)) + 25569.),
        _ => {}
    }
    let value = read(host, &args[0])?;
    let n = value as i32;
    let other = || read(host, &args[1]).map(|num| num as i32);
    let result = match name {
        "DATEVALUE" => n,
        "TIMEVALUE" => return Ok(value.fract()),
        "HOUR" | "MINUTE" | "SECOND" => {
            let seconds = (value.fract() * 86400.).round() as i32;
            match name {
                "HOUR" => seconds / 3600 % 24,
                "MINUTE" => seconds / 60 % 60,
                _ => seconds % 60,
            }
        }
        "YEAR" => parts(n).0,
        "MONTH" => parts(n).1 as i32 + 1,
        "DAY" => parts(n).2,
        "DAYS" => n - other()?,
        "DAYS360" => {
            return Ok(super::bonds::days(
                n,
                other()?,
                if args.get(2).is_some_and(|v| v.truth() == Ok(true)) {
                    4
                } else {
                    0
                },
            ));
        }
        "YEARFRAC" => {
            let basis = optional(2, 0.)?.trunc() as i32;
            if !(0..=4).contains(&basis) {
                return Err(NUM.into());
            }
            let end = other()?;
            let (low, high) = (n.min(end), n.max(end));
            return Ok(
                super::bonds::days(low, high, basis) / super::bonds::year_days(low, high, basis)
            );
        }
        "DATEDIF" => difference(n, other()?, &args[2])?,
        "EDATE" | "EOMONTH" => {
            let months = b()?.trunc();
            if months.abs() > 120000. {
                return Err(NUM.into());
            }
            let (y, m, d) = parts(n);
            let target = m as i32 + months as i32;
            let last = shifted(y, target + 1, 0);
            checked(if name == "EOMONTH" {
                last
            } else {
                last.min(shifted(y, target, d))
            })?
        }
        "WEEKDAY" | "WEEKNUM" => week(n, optional(1, 1.)? as i32, name == "WEEKDAY")?,
        "ISOWEEKNUM" => week(n, 21, false)?,
        _ => business(host, name, args, n)?,
    };
    Ok(f64::from(result))
}

#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
pub(super) fn volatile(name: &str, args: &[Value]) -> Result<Value> {
    if name == "RAND" {
        return Ok(Number(js_sys::Math::random()));
    }
    if name == "RANDBETWEEN" {
        let (low, high) = (args[0].number()?.ceil(), args[1].number()?.floor());
        if low > high {
            return Err(NUM.into());
        }
        return Ok(Number(
            low + (js_sys::Math::random() * (high - low + 1.)).floor(),
        ));
    }
    let now = js_sys::Date::new_0();
    let day = serial(
        now.get_full_year() as i32,
        now.get_month() as usize,
        now.get_date() as i32,
    );
    let seconds = if name == "NOW" {
        now.get_hours() * 3600 + now.get_minutes() * 60 + now.get_seconds()
    } else {
        0
    };
    Ok(Number(f64::from(day) + f64::from(seconds) / 86400.))
}

#[cfg(not(all(feature = "wasm", target_arch = "wasm32")))]
pub(super) fn volatile(_name: &str, _args: &[Value]) -> Result<Value> {
    Err("#N/A".into())
}

#[cfg(test)]
mod tests {
    use super::parts;
    use super::serial;

    #[test]
    fn every_excel_day_round_trips_across_month_and_century_boundaries() {
        let mut next = 1;
        for year in 1900..=9999 {
            let leap = year == 1900 || year % 400 == 0 || year % 4 == 0 && year % 100 != 0;
            let lengths = [
                31,
                if leap { 29 } else { 28 },
                31,
                30,
                31,
                30,
                31,
                31,
                30,
                31,
                30,
                31,
            ];
            for (month, length) in lengths.into_iter().enumerate() {
                for day in 1..=length {
                    assert_eq!(parts(next), (year, month, day));
                    assert_eq!(serial(year, month, day), next);
                    next += 1;
                }
            }
        }
        assert_eq!(next, 2_958_466);
    }
}
