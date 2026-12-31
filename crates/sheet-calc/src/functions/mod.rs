//! Shared eager kernels for the foreground and the worksheet interpreter.
mod arrays;
mod bonds;
mod criteria;
pub(crate) mod dates;
mod decimal;
mod distributions;
mod engineering;
mod financial;
pub(crate) mod formats;
mod lookup;
mod numeric;
mod pattern;
mod ranges;
mod samples;
mod scalar;
mod statistics;
mod text;
mod units;

pub(crate) use self::decimal::round;
pub(crate) use self::financial::dated;
pub(crate) use self::ranges::Arg;
pub(crate) use self::ranges::Range;
pub(crate) use self::scalar::Annuity;
pub(crate) use self::scalar::CashFlow;
pub(crate) use self::scalar::ScalarFn;
pub(crate) use self::statistics::Moments;
pub(crate) use self::statistics::Reduction;
use crate::Result;
use crate::Value;
use crate::Value::Array;
use crate::Value::Bool;
use crate::Value::Empty;
use crate::Value::Number;
use crate::Value::Text;

type Answer = Option<Result<Value>>;

fn error(message: &'static str) -> Answer {
    Some(Err(message.into()))
}

impl Value {
    fn len(&self) -> usize {
        match self {
            Array(rows) => rows.len() * rows[0].len(),
            _ => 1,
        }
    }

    fn at(&self, i: usize) -> &Value {
        match self {
            Array(rows) => {
                let width = rows[0].len();
                &rows[i / width][i % width]
            }
            v => v,
        }
    }

    fn cells(&self) -> impl Iterator<Item = &Value> {
        (0..self.len()).map(|i| self.at(i))
    }

    fn blank(&self) -> bool {
        matches!(self, Empty) || matches!(self, Text(t) if t.is_empty())
    }
}

pub(crate) fn eager(host: &dyn crate::Functions, name: &str, args: &[Value]) -> Result<Value> {
    let value = match name {
        "TODAY" | "NOW" | "RAND" | "RANDBETWEEN" => dates::volatile(name, args),
        "DATE" | "DATEVALUE" | "DATEDIF" | "DAY" | "HOUR" | "MINUTE" | "SECOND" | "MONTH"
        | "YEAR" | "DAYS" | "DAYS360" | "EDATE" | "EOMONTH" | "TIME" | "TIMEVALUE" | "WEEKDAY"
        | "ISOWEEKNUM" | "WEEKNUM" | "NETWORKDAYS" | "NETWORKDAYS.INTL" | "WORKDAY"
        | "WORKDAY.INTL" | "EPOCHTODATE" | "TO_DATE" | "YEARFRAC" => {
            dates::calculate(name, args).map(Number)
        }
        "DGET" | "DAVERAGE" | "DCOUNT" | "DCOUNTA" | "DMAX" | "DMIN" | "DPRODUCT" | "DSTDEV"
        | "DSTDEVP" | "DSUM" | "DVAR" | "DVARP" => criteria::database(name, args),
        "MMULT" | "UNIQUE" | "HSTACK" | "VSTACK" | "TRANSPOSE" | "FILTER" | "SORT" | "SORTN"
        | "SPLIT" | "CHOOSECOLS" | "CHOOSEROWS" | "TAKE" | "DROP" => arrays::evaluate(name, args),
        "REGEXMATCH" | "REGEXEXTRACT" | "REGEXREPLACE" => pattern::evaluate(name, args),
        "ISURL" => {
            Ok(Bool(url::Url::parse(&args[0].text()).is_ok_and(|url| {
                url.host_str().is_some_and(|host| !host.is_empty())
            })))
        }
        "DOLLAR" => text::money(
            args.first().ok_or("#VALUE!")?.number()?,
            args,
            host.currency().or(Some("$#;($#);.;,")),
        )
        .map(|s| Text(s.into())),
        "CONVERT" => units::convert(args).map(Number),
        _ => evaluate(name, args).unwrap_or_else(|| host.call(name, args)),
    }?;
    if matches!(value, Number(n) if !n.is_finite()) {
        return Err("#NUM!".into());
    }
    Ok(value)
}

pub(crate) fn evaluate(name: &str, args: &[Value]) -> Answer {
    let first = args.first();
    let result = match name {
        "TRUE" => Bool(true),
        "FALSE" => Bool(false),
        "NA" => return error("#N/A"),
        "ISBLANK" => Bool(matches!(first?, Empty)),
        "ISNUMBER" => Bool(matches!(first?, Number(n) if n.is_finite())),
        "ISTEXT" => Bool(matches!(first?, Text(_))),
        "ISLOGICAL" => Bool(matches!(first?, Bool(_))),
        "NOT" => match first? {
            Text(_) => return error("#VALUE!"),
            Array(_) => Bool(false),
            value => Bool(!value.truth().ok()?),
        },
        "AND" | "OR" | "XOR" => {
            let mut result = None;
            for value in args.iter().flat_map(Value::cells) {
                if let Number(_) | Bool(_) = value {
                    let truth = value.truth().ok()?;
                    result = Some(if name == "AND" {
                        result.unwrap_or(true) && truth
                    } else if name == "XOR" {
                        result.unwrap_or(false) ^ truth
                    } else {
                        result.unwrap_or(false) || truth
                    });
                }
            }
            let Some(answer) = result else {
                return error("#VALUE!");
            };
            Bool(answer)
        }
        "COUNTBLANK" | "COUNTA" => Number(
            args.iter()
                .flat_map(Value::cells)
                .filter(|v| v.blank() == (name == "COUNTBLANK"))
                .count() as f64,
        ),
        "ROWS" | "COLUMNS" => {
            let Array(rows) = first? else {
                return Some(Ok(Number(1.)));
            };
            Number(if name == "ROWS" {
                rows.len()
            } else {
                rows[0].len()
            } as f64)
        }
        "ISNONTEXT" => Bool(!matches!(first?, Text(_))),
        "TYPE" => Number(match first? {
            Array(_) => 64.,
            Bool(_) => 4.,
            Text(_) => 2.,
            _ => 1.,
        }),
        "ISEVEN" | "ISODD" => {
            Bool((first?.number().ok()?.trunc() % 2. == 0.) == (name == "ISEVEN"))
        }
        "N" => Number(match first? {
            Number(n) => *n,
            Bool(v) => f64::from(*v),
            _ => 0.,
        }),
        "ISBETWEEN" => {
            let n = args[0].number().ok()?;
            let low = args[1].number().ok()?;
            let high = args[2].number().ok()?;
            Bool(
                (if args.get(3).is_none_or(|v| v.truth() == Ok(true)) {
                    n >= low
                } else {
                    n > low
                }) && (if args.get(4).is_none_or(|v| v.truth() == Ok(true)) {
                    n <= high
                } else {
                    n < high
                }),
            )
        }
        "ISEMAIL" => {
            let address = first?.text();
            Bool(
                !address.chars().any(char::is_whitespace)
                    && address.split_once('@').is_some_and(|(user, domain)| {
                        !user.is_empty()
                            && !domain.contains('@')
                            && domain
                                .char_indices()
                                .any(|(i, c)| c == '.' && i > 0 && i + 1 < domain.len())
                    }),
            )
        }
        "IFS" | "SWITCH" => {
            let switch = name == "SWITCH";
            let (pairs, rest) = args[usize::from(switch)..].as_chunks::<2>();
            let found = pairs.iter().find(|[key, _]| {
                if switch {
                    key == &args[0]
                } else {
                    key.truth() == Ok(true)
                }
            });
            let Some(value) = found
                .map(|pair| &pair[1])
                .or_else(|| if switch { rest.first() } else { None })
            else {
                return error("#N/A");
            };
            return lookup::scalar(value);
        }
        "CHOOSE" => {
            let i = first?.number().ok()?;
            if i < 1. || i.fract() != 0. {
                return error("#VALUE!");
            }
            return args
                .get(i as usize)
                .map_or_else(|| error("#VALUE!"), lookup::scalar);
        }
        "HYPERLINK" => return lookup::scalar(args.last()?),
        "TEXT" | "UPPER" | "LOWER" | "TRIM" | "LEN" | "LEFT" | "RIGHT" | "MID" | "CHAR"
        | "UNICHAR" | "UNICODE" | "CODE" | "CLEAN" | "CONCAT" | "CONCATENATE" | "TEXTJOIN"
        | "JOIN" | "EXACT" | "FIND" | "SEARCH" | "PROPER" | "T" | "VALUE" | "NUMBERVALUE"
        | "REPLACE" | "REPT" | "SUBSTITUTE" | "FIXED" | "ENCODEURL" => {
            return text::evaluate(name, args);
        }
        "BITAND" | "BITOR" | "BITXOR" | "BITLSHIFT" | "BITRSHIFT" | "BASE" | "DECIMAL"
        | "BIN2DEC" | "OCT2DEC" | "HEX2DEC" | "DEC2BIN" | "DEC2OCT" | "DEC2HEX" | "ROMAN"
        | "ARABIC" => return Some(engineering::evaluate(name, args)),
        _ => {
            return native(name, args)
                .or_else(|| numeric::evaluate(name, args))
                .or_else(|| statistics::evaluate(name, args));
        }
    };
    Some(Ok(result))
}

pub(crate) fn native(name: &str, args: &[Value]) -> Answer {
    if let Some(function) = ScalarFn::resolve(name, args.len()) {
        return Some(function.evaluate(args));
    }
    financial::evaluate(name, args).or_else(|| samples::evaluate(name, args))
}

pub(crate) fn uses_ranges(name: &str) -> bool {
    matches!(
        name,
        "SUMIF"
            | "SUMIFS"
            | "COUNTIF"
            | "COUNTIFS"
            | "AVERAGEIF"
            | "AVERAGEIFS"
            | "MAXIFS"
            | "MINIFS"
            | "CORREL"
            | "PEARSON"
            | "COVAR"
            | "COVARIANCE.P"
            | "COVARIANCE.S"
            | "XLOOKUP"
            | "XMATCH"
            | "MATCH"
            | "VLOOKUP"
            | "HLOOKUP"
            | "LOOKUP"
            | "INDEX"
    )
}

pub(crate) fn ranged(name: &str, args: &[Arg]) -> Answer {
    match name {
        "CORREL" | "PEARSON" | "COVAR" | "COVARIANCE.P" | "COVARIANCE.S" => {
            statistics::paired(name, args)
        }
        "XLOOKUP" | "XMATCH" | "MATCH" | "VLOOKUP" | "HLOOKUP" | "LOOKUP" | "INDEX" => {
            lookup::evaluate(name, args)
        }
        _ => criteria::evaluate(name, args),
    }
}
