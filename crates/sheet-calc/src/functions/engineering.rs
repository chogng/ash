use crate::Result;
use crate::Value;
use crate::Value::Number;
use crate::Value::Text;

const NUM: &str = "#NUM!";
const VALUE: &str = "#VALUE!";
const ROMAN: [(u32, char); 7] = [
    (1, 'I'),
    (5, 'V'),
    (10, 'X'),
    (50, 'L'),
    (100, 'C'),
    (500, 'D'),
    (1000, 'M'),
];

fn roman(n: f64, form: f64) -> Result<String> {
    if n.abs() > 3999. {
        return Err(NUM.into());
    }
    if n < 0. || !(0.0..=4.).contains(&form) {
        return Err(VALUE.into());
    }
    let mut n = n as u32;
    let mut result = String::new();
    for (i, &(value, digit)) in ROMAN.iter().enumerate().rev() {
        while n >= value {
            n -= value;
            result.push(digit);
        }
        if i == 0 {
            break;
        }
        let mut j = (i - 1) & !1;
        if n >= value - ROMAN[j].0 {
            for _ in 0..form as usize {
                if j == 0 || n < value - ROMAN[j - 1].0 {
                    break;
                }
                j -= 1;
            }
            result.push(ROMAN[j].1);
            result.push(digit);
            n -= value - ROMAN[j].0;
        }
    }
    Ok(result)
}

fn arabic(input: &str) -> Result<f64> {
    let value = input.trim();
    let negative = value.starts_with('-');
    let mut total = 0.;
    let mut previous = 0.;
    for c in value.strip_prefix('-').unwrap_or(value).chars() {
        let n = f64::from(
            ROMAN
                .iter()
                .find(|(_, d)| *d == c.to_ascii_uppercase())
                .ok_or(VALUE)?
                .0,
        );
        total += n - if previous < n { 2. * previous } else { 0. };
        previous = n;
    }
    Ok(if negative { -total } else { total })
}

fn bit(n: f64) -> Result<u64> {
    if !(0.0..281474976710656.).contains(&n) {
        return Err(NUM.into());
    }
    Ok(n as u64)
}

fn encode(n: f64, base: f64, width: f64, signed: bool) -> Result<String> {
    if !(2.0..=36.).contains(&base) {
        return Err(NUM.into());
    }
    let radix = base as u64;
    let mut places = width;
    let mut value = if signed {
        let modulus = radix.pow(10) as f64;
        if !(-modulus / 2.0..modulus / 2.).contains(&n) {
            return Err(NUM.into());
        }
        if n.trunc() < 0. {
            places = 10.;
            (modulus + n.trunc()) as u64
        } else {
            n as u64
        }
    } else {
        if !(0.0..9007199254740992.).contains(&n) {
            return Err(NUM.into());
        }
        n as u64
    };
    if !(0.0..=32767.).contains(&places) {
        return Err(NUM.into());
    }
    let mut digits = String::new();
    loop {
        digits.push(char::from_digit((value % radix) as u32, radix as u32).ok_or(NUM)?);
        value /= radix;
        if value == 0 {
            break;
        }
    }
    let places = places as usize;
    if signed && places != 0 && digits.len() > places {
        return Err(NUM.into());
    }
    let mut result = "0".repeat(places.saturating_sub(digits.len()));
    result.extend(digits.chars().rev().map(|c| c.to_ascii_uppercase()));
    Ok(result)
}

fn decode(input: &str, base: f64, signed: bool) -> Result<f64> {
    let s = input.trim();
    if s.is_empty() || s.len() > if signed { 10 } else { 255 } || !(2.0..=36.).contains(&base) {
        return Err(NUM.into());
    }
    let radix = base.trunc();
    let mut n = 0.;
    for c in s.chars() {
        n = n * radix + f64::from(c.to_digit(radix as u32).ok_or(NUM)?);
    }
    let modulus = radix.powi(10);
    Ok(if signed && n >= modulus / 2. {
        n - modulus
    } else {
        n
    })
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Result<Value> {
    let optional = |i| {
        args.get(i)
            .map(Value::number)
            .transpose()
            .map(|v| v.unwrap_or(0.))
    };
    let base = || match name {
        "DEC2BIN" | "BIN2DEC" => Ok(2.),
        "DEC2OCT" | "OCT2DEC" => Ok(8.),
        "DEC2HEX" | "HEX2DEC" => Ok(16.),
        _ => args[1].number(),
    };
    match name {
        "ROMAN" => Ok(Text(roman(args[0].number()?, optional(1)?)?.into())),
        "ARABIC" => arabic(&args[0].text()).map(Number),
        "DECIMAL" | "BIN2DEC" | "OCT2DEC" | "HEX2DEC" => {
            decode(&args[0].text(), base()?, name != "DECIMAL").map(Number)
        }
        "BASE" | "DEC2BIN" | "DEC2OCT" | "DEC2HEX" => Ok(Text(
            encode(
                args[0].number()?,
                base()?,
                optional(if name == "BASE" { 2 } else { 1 })?,
                name != "BASE",
            )?
            .into(),
        )),
        _ => {
            let a = bit(args[0].number()?)?;
            let b = args[1].number()?;
            let result = match name {
                "BITAND" => a & bit(b)?,
                "BITOR" => a | bit(b)?,
                "BITXOR" => a ^ bit(b)?,
                _ => {
                    if b.abs() > 53. {
                        return Err(NUM.into());
                    }
                    let shift = if name == "BITLSHIFT" {
                        b as i32
                    } else {
                        -(b as i32)
                    };
                    if shift < 0 {
                        a >> (-shift)
                    } else if a > ((1u64 << 48) - 1) >> shift {
                        return Err(NUM.into());
                    } else {
                        a << shift
                    }
                }
            };
            Ok(Number(result as f64))
        }
    }
}
