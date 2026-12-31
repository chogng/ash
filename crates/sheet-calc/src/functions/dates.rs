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

pub(super) fn financial_date(value: &Value) -> crate::Result<f64> {
    match value {
        Value::Text(text) => value
            .number()
            .or_else(|_| parse_serial(text, false, "").ok_or_else(|| VALUE.into())),
        _ => value.number(),
    }
}

pub(super) fn parts(value: i32) -> (i32, usize, i32) {
    // Excel exposes the day before January 1 as January 0.
    if value == 0 {
        return (1900, 0, 0);
    }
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
pub(super) const END: i32 = 2_958_466;

fn checked(day: i32) -> Result<i32> {
    if (0..END).contains(&day) {
        Ok(day)
    } else {
        Err(NUM.into())
    }
}

fn clock(text: &str, meridiem: Option<bool>) -> Option<f64> {
    let mut fields = text.split(':');
    let mut hour = fields.next()?.parse::<u32>().ok()?;
    let minute = match fields.next() {
        Some(m) => m.parse::<u32>().ok()?,
        None if meridiem.is_some() => 0,
        None => return None,
    };
    let second = fields.next().unwrap_or("0").parse::<f64>().ok()?;
    if fields.next().is_some() || minute >= 60 || !(0.0..60.).contains(&second) {
        return None;
    }
    if let Some(pm) = meridiem {
        if !(1..=12).contains(&hour) {
            return None;
        }
        hour = hour % 12 + if pm { 12 } else { 0 };
    }
    Some((f64::from(hour) * 3600. + f64::from(minute * 60) + second) / 86400.)
}

fn current_year() -> i32 {
    #[cfg(all(feature = "wasm", target_arch = "wasm32"))]
    {
        js_sys::Date::new_0().get_full_year() as i32
    }
    #[cfg(not(all(feature = "wasm", target_arch = "wasm32")))]
    {
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default();
        parts(25569 + (now.as_secs() / 86400) as i32).0
    }
}

fn calendar(text: &str, day_first: bool, local_months: &str) -> Option<i32> {
    // Numeric dates use a single separator. Treating every punctuation
    // mark as interchangeable would turn malformed amounts and fractions
    // such as 1,2,3 and 2 1/0 into valid dates.
    let named = text.chars().any(char::is_alphabetic);
    let separator = text.chars().find(|c| !c.is_ascii_digit())?;
    if !named && !matches!(separator, '-' | '/' | '.') {
        return None;
    }
    let mut fields = text
        .split(|c| {
            if named {
                matches!(c, '-' | '/' | '.' | ',' | ' ')
            } else {
                c == separator
            }
        })
        .filter(|s| !named || !s.is_empty());
    let (a, b, c) = (fields.next()?, fields.next()?, fields.next());
    if fields.next().is_some() || text.starts_with(['-', '.', '/', ',']) {
        return None;
    }
    let month_name = |field: &str| {
        if !named || field.is_empty() {
            return None;
        }
        let locale = ooxml_numfmt::Locale::en_us();
        locale
            .month_names_short
            .iter()
            .chain(&locale.month_names_full)
            .position(|s| field.eq_ignore_ascii_case(s))
            .or_else(|| {
                local_months
                    .split('|')
                    .position(|s| s.trim_end_matches('.') == field)
            })
            .map(|i| (i % 12 + 1) as i32)
    };
    let numeric = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_digit())
            .then(|| s.parse::<i32>().ok())
            .flatten()
    };
    let (year, month, day) = if a.len() == 4
        && let Some(y) = numeric(a)
    {
        (
            y,
            numeric(b).or_else(|| month_name(b))?,
            numeric(c.unwrap_or("1"))?,
        )
    } else {
        let (month, day) = match (numeric(a), numeric(b)) {
            (Some(day), None) => (month_name(b)?, day),
            (None, Some(day)) => (month_name(a)?, day),
            (Some(day), Some(month)) if day_first => (month, day),
            (Some(month), Some(day)) => (month, day),
            _ => return None,
        };
        match c {
            Some(y) => {
                let year = numeric(y)?;
                let year = if y.len() <= 2 {
                    year + if year < 30 { 2000 } else { 1900 }
                } else {
                    year
                };
                (year, month, day)
            }
            None if day >= 1900 => (day, month, 1),
            None => (current_year(), month, day),
        }
    };
    if !(1900..=9999).contains(&year)
        || !(1..=12).contains(&month)
        || !(1..=month_length(year, month as usize - 1)).contains(&day)
    {
        return None;
    }
    Some(serial(year, month as usize - 1, day))
}

// Localized grid inputs and formula text use the same Excel calendar. Only
// time-only inputs may exceed 24 hours, for elapsed-time formats such as [h].
#[cfg_attr(all(feature="wasm",target_arch="wasm32"), wasm_bindgen::prelude::wasm_bindgen(js_name = parseSerial))]
pub fn parse_serial(input: &str, day_first: bool, local_months: &str) -> Option<f64> {
    let text = input.trim();
    if text.is_empty() || text.len() > 256 {
        return None;
    }
    let mut meridiem = None;
    let mut date = text;
    let mut fraction = 0.;
    if let Some(suffix) = text.get(text.len().saturating_sub(2)..)
        && (suffix.eq_ignore_ascii_case("am") || suffix.eq_ignore_ascii_case("pm"))
    {
        meridiem = Some(suffix.eq_ignore_ascii_case("pm"));
        date = text[..text.len() - 2].trim_end();
    }
    if meridiem.is_some() || date.contains(':') {
        let (prefix, time) = date.rsplit_once(['T', 't', ' ']).unwrap_or(("", date));
        fraction = clock(time, meridiem)?;
        if prefix.is_empty() {
            return (fraction < f64::from(END)).then_some(fraction);
        }
        if fraction >= 1. {
            return None;
        }
        date = prefix;
    }
    Some(f64::from(calendar(date, day_first, local_months)?) + fraction)
}

fn read(v: &Value) -> Result<f64> {
    let n = financial_date(v)?;
    if !(0.0..f64::from(END)).contains(&n) {
        return Err(NUM.into());
    }
    Ok(n)
}

#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
#[wasm_bindgen::prelude::wasm_bindgen(js_name = serialParts)]
pub fn serial_parts(value: f64) -> Option<Vec<i32>> {
    if !(0.0..f64::from(END)).contains(&value) {
        return None;
    }
    let (year, month, day) = parts(value as i32);
    let seconds = (value.fract() * 86400.).round() as i32;
    Some(vec![
        year,
        month as i32 + 1,
        day,
        seconds / 3600,
        seconds / 60 % 60,
        seconds % 60,
    ])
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

fn business(name: &str, args: &[Value], start: i32) -> Result<i32> {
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
                let day = read(v)? as i32;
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
    let end = read(&args[1])? as i32;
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

pub(super) fn calculate(name: &str, args: &[Value]) -> Result<f64> {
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
    let value = read(&args[0])?;
    let n = value as i32;
    let other = || read(&args[1]).map(|num| num as i32);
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
            // Excel's month-shift functions use Gregorian month ends even
            // though DATE and serial arithmetic include the phantom leap day.
            let (y, m, d) = parts(n);
            let target = m as i32 + months as i32;
            let year = y + target.div_euclid(12);
            let month = target.rem_euclid(12) as usize;
            let last_day = month_length(year, month) - i32::from(year == 1900 && month == 1);
            let last = serial(year, month, last_day);
            checked(if name == "EOMONTH" {
                last
            } else {
                last.min(shifted(y, target, d))
            })?
        }
        "WEEKDAY" | "WEEKNUM" => week(n, optional(1, 1.)? as i32, name == "WEEKDAY")?,
        "ISOWEEKNUM" => week(n, 21, false)?,
        _ => business(name, args, n)?,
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
