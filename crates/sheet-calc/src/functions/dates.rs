use super::Answer;
use super::error;
use crate::Value;
use crate::Value::Number;

const MONTHS: [i32; 12] = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

fn days_before(year: i32) -> i32 {
    let y = year - 1;
    365 * y + y / 4 - y / 100 + y / 400
}

fn month_length(year: i32, index: usize) -> i32 {
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    MONTHS[index] + i32::from(index == 1 && leap)
}

fn serial(year: i32, month: usize, day: i32) -> i32 {
    let days = days_before(year) + (0..month).map(|i| month_length(year, i)).sum::<i32>() + day;
    days - days_before(1900) + i32::from(days > days_before(1900) + 59)
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Answer {
    if name == "DATE" {
        let year = args[0].number().ok()?;
        let month = args[1].number().ok()?;
        let day = args[2].number().ok()?;
        if ![year, month, day]
            .iter()
            .all(|value| value.abs() <= 9999. && value.fract() == 0.)
        {
            return None;
        }
        let mut year = year as i32;
        if (0..=99).contains(&year) {
            year += 1900;
        }
        let month = month as i32 - 1;
        year += month.div_euclid(12);
        if !(1900..=9999).contains(&year) {
            return None;
        }
        let result = serial(year, month.rem_euclid(12) as usize, day as i32);
        if !(1..=2958465).contains(&result) {
            return None;
        }
        return Some(Ok(Number(f64::from(result))));
    }
    // Preserve the host's serial conversion around the Excel 1900 leap day.
    // Text dates use the host's locale and time zone parser.
    let Number(value) = args[0] else { return None };
    if !(0.0..2958466.).contains(&value) {
        return error("#NUM!");
    }
    let days = match value as i32 {
        59 | 60 => 60,
        n if n > 60 => n - 1,
        n => n,
    };
    let absolute = days_before(1900) + days - 1;
    let mut year = absolute / 365 + 1;
    while days_before(year) > absolute {
        year -= 1;
    }
    let mut remaining = absolute - days_before(year);
    let mut index = 0;
    while remaining >= month_length(year, index) {
        remaining -= month_length(year, index);
        index += 1;
    }
    Some(Ok(Number(match name {
        "YEAR" => f64::from(year),
        "MONTH" => (index + 1) as f64,
        _ => f64::from(remaining + 1),
    })))
}
