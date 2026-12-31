//! Excel masks shared by TEXT, the grid and workbook import.
use ooxml_numfmt::FormatOptions;
use ooxml_numfmt::Locale;
use ooxml_numfmt::NumberFormat;
use ooxml_numfmt::Section;
use ooxml_numfmt::ast::DatePart;
use ooxml_numfmt::ast::FormatPart;
use std::cell::RefCell;
use std::collections::VecDeque;

thread_local! {
    // Recalculation usually walks one column at a time. Keep a few compiled
    // masks for interleaved columns, without retaining workbook values.
    static MASKS: RefCell<VecDeque<(String, NumberFormat)>> = const { RefCell::new(VecDeque::new()) };
}

fn with_mask<T>(code: &str, render: impl FnOnce(&NumberFormat) -> Option<T>) -> Option<T> {
    if code.len() > 4096 {
        return None;
    }
    MASKS.with_borrow_mut(|masks| {
        if let Some(index) = masks.iter().position(|(key, _)| key == code) {
            masks.swap(0, index);
        } else {
            if code.encode_utf16().count() > 1024 {
                return None;
            }
            let mask = NumberFormat::parse(code).ok()?;
            // Fractional seconds in the formatter use a u32 multiplier.
            if mask
                .sections()
                .iter()
                .flat_map(|s| s.parts())
                .any(|p| matches!(p, FormatPart::DatePart(DatePart::SubSecond(n)) if *n > 9))
            {
                return None;
            }
            masks.truncate(15);
            masks.push_front((code.to_owned(), mask));
        }
        render(&masks.front()?.1)
    })
}

// Round in decimal before asking the binary formatter to pad the digits.
pub(super) fn fixed(n: f64, places: usize, grouped: bool, separators: &str) -> String {
    let mut buffer = ryu_js::Buffer::new();
    let digits = buffer.format_to_fixed(
        super::round("ROUND", n.abs(), places as f64).unwrap_or(n.abs()),
        places as u8,
    );
    let mut symbols = separators.chars();
    let point_symbol = symbols.next().unwrap_or('.');
    let group_symbol = symbols.next().unwrap_or(',');
    if (!grouped && point_symbol == '.') || digits.contains('e') {
        return digits.to_owned();
    }
    let point = digits.find('.').unwrap_or(digits.len());
    let mut output = String::new();
    for (i, c) in digits.chars().enumerate() {
        if i > 0 && i < point && (point - i).is_multiple_of(3) {
            output.push(group_symbol);
        }
        output.push(if c == '.' { point_symbol } else { c });
    }
    output
}

// The common fixed-point subset can write directly from the binary value.
// Padding, optional digits, scaling commas and sections require the full mask.
fn simple(code: &str, value: f64, separators: &str) -> Option<String> {
    let mask = code.strip_prefix('$').unwrap_or(code);
    let mask = mask.strip_suffix('%').unwrap_or(mask);
    let (integer, places) = match mask.split_once('.') {
        Some((integer, digits))
            if (1..=15).contains(&digits.len()) && digits.bytes().all(|b| b == b'0') =>
        {
            (integer, digits.len())
        }
        Some(_) => return None,
        None => (mask, 0),
    };
    if !matches!(integer, "0" | "#,##0") {
        return None;
    }
    let percent = code.ends_with('%');
    let n = if percent {
        super::round("ROUND", value, places as f64 + 2.)? * 100.
    } else {
        value
    };
    if n.abs() >= 1e21 {
        return None;
    }
    let mut output = fixed(n, places, integer == "#,##0", separators);
    if code.starts_with('$') {
        output.insert(0, '$');
    }
    if n < 0. {
        output.insert(0, '-');
    }
    if percent {
        output.push('%');
    }
    Some(output)
}

// Locale accepts static labels. Bind workbook-specific month and weekday
// names to semantic parts so quoted words and text values remain untouched.
fn localized(mask: &NumberFormat, value: f64, names: &str) -> Option<NumberFormat> {
    let (_, month, _) = super::dates::parts(value as i32);
    let weekday = (value as usize + 6) % 7;
    let labels: Vec<_> = names.split('|').collect();
    if labels.len() != 38 {
        return None;
    }
    let sections = mask
        .sections()
        .iter()
        .map(|section| {
            let parts = section
                .parts()
                .iter()
                .map(|part| {
                    let label = match part {
                        FormatPart::DatePart(DatePart::MonthAbbr) => labels[month],
                        FormatPart::DatePart(DatePart::MonthFull) => labels[12 + month],
                        FormatPart::DatePart(DatePart::MonthLetter) => {
                            return FormatPart::Literal(
                                labels[12 + month].chars().take(1).collect(),
                            );
                        }
                        FormatPart::DatePart(DatePart::DayAbbr) => labels[24 + weekday],
                        FormatPart::DatePart(DatePart::DayFull) => labels[31 + weekday],
                        _ => return part.clone(),
                    };
                    FormatPart::Literal(label.to_owned())
                })
                .collect();
            Section::new(section.condition(), section.color(), parts)
        })
        .collect();
    NumberFormat::from_sections(sections).ok()
}

// Determine precision in the input units before scaling or rendering.
// Leave dates, fractions and General to their own formatting rules.
fn rounded_input(section: &Section, value: f64) -> f64 {
    if section.has_date_parts() || value == 0. {
        return value;
    }
    let mut point = false;
    let mut integers = 0;
    let mut places = 0;
    let mut scale = 0;
    let mut scientific = false;
    let mut commas = 0;
    for part in section.parts() {
        match part {
            FormatPart::Digit(_) if !scientific => {
                if point {
                    places += 1;
                } else {
                    integers += 1;
                    commas = 0;
                }
            }
            FormatPart::DecimalPoint => point = true,
            FormatPart::ThousandsSeparator => commas += 1,
            FormatPart::Percent => scale += 2,
            FormatPart::Scientific { .. } => scientific = true,
            FormatPart::Fraction(_) | FormatPart::GeneralNumber => return value,
            _ => {}
        }
    }
    if integers + places == 0 {
        return value;
    }
    if scientific {
        let width = integers.max(1);
        scale -= ((value.abs().log10().floor() as i32 + scale).div_euclid(width)) * width;
    }
    super::round("ROUND", value, f64::from(places + scale - 3 * commas)).unwrap_or(value)
}

#[cfg_attr(all(feature="wasm",target_arch="wasm32"), wasm_bindgen::prelude::wasm_bindgen(js_name = formatNumber))]
pub fn number(code: &str, value: f64, separators: &str, names: &str) -> Option<String> {
    if !value.is_finite() {
        return None;
    }
    if let Some(result) = simple(code, value, separators) {
        return Some(result);
    }
    with_mask(code, |mask| {
        let mut symbols = separators.chars();
        let section = mask.sections().get(mask.select_section_index(value))?;
        let mut options = FormatOptions {
            locale: Locale {
                decimal_separator: symbols.next().unwrap_or('.'),
                thousands_separator: symbols.next().unwrap_or(','),
                ..Locale::en_us()
            },
            ..Default::default()
        };
        if section.has_date_parts() {
            // Date punctuation is literal, even when the workbook groups
            // numbers with a period or a space.
            if !(0.0..f64::from(super::dates::END)).contains(&value) {
                return None;
            }
            options.locale.decimal_separator = '.';
            options.locale.thousands_separator = ',';
        }
        let local;
        let mask = if !names.is_empty() && (1.0..f64::from(super::dates::END)).contains(&value) {
            local = localized(mask, value, names)?;
            &local
        } else {
            mask
        };
        let rounded = rounded_input(section, value);
        // A rounded zero or threshold must not switch the chosen section.
        let input = if mask.sections().len() == 1
            || mask.select_section_index(rounded) == mask.select_section_index(value)
        {
            rounded
        } else {
            value
        };
        let mut result = mask.try_format(input, &options).ok()?;
        // The crate emits scientific mantissas with an invariant point.
        // Localize that field only, preserving literal punctuation.
        let decimal = options.locale.decimal_separator;
        if decimal != '.'
            && section
                .parts()
                .iter()
                .any(|p| matches!(p, FormatPart::Scientific { .. }))
            && section.parts().contains(&FormatPart::DecimalPoint)
            && let Some((mantissa, _)) = result.rsplit_once(['e', 'E'])
            && let Some(point) = mantissa.rfind('.')
            && mantissa[point + 1..].bytes().all(|c| c.is_ascii_digit())
        {
            result.replace_range(point..point + 1, &decimal.to_string());
        }
        Some(result)
    })
}

#[cfg(all(feature = "wasm", target_arch = "wasm32"))]
#[wasm_bindgen::prelude::wasm_bindgen(js_name = formatText)]
pub fn format_text(code: &str, text: &str) -> Option<String> {
    with_mask(code, |mask| {
        mask.try_format_text(text, &FormatOptions::default()).ok()
    })
}

#[cfg(any(test, all(feature = "wasm", target_arch = "wasm32")))]
#[cfg_attr(
    all(feature = "wasm", target_arch = "wasm32"),
    wasm_bindgen::prelude::wasm_bindgen
)]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum MaskKind {
    Invalid,
    Number,
    Time,
    Calendar,
}

// Imported 1904 workbooks shift calendar dates only. Minutes, durations,
// quoted labels and escaped date letters must never trigger that shift.
#[cfg(any(test, all(feature = "wasm", target_arch = "wasm32")))]
#[cfg_attr(all(feature="wasm",target_arch="wasm32"), wasm_bindgen::prelude::wasm_bindgen(js_name = maskKind))]
pub fn mask_kind(code: &str) -> MaskKind {
    use ooxml_numfmt::parser::lexer::Lexer;
    use ooxml_numfmt::parser::tokens::Token;

    with_mask(code, |mask| {
        // The parser accepts unquoted words as a sequence of literals and
        // date codes. The editor requires explicit quoting for labels.
        let mut kind = MaskKind::Invalid;
        let mut bracket = false;
        let mut lexer = Lexer::new(code);
        loop {
            match lexer.next_token().ok()?.token {
                Token::Eof => break,
                Token::General if !bracket => kind = MaskKind::Number,
                Token::OpenBracket => bracket = true,
                Token::CloseBracket => bracket = false,
                Token::Literal(c) if !bracket && c.is_ascii_alphabetic() => return None,
                _ => {}
            }
        }
        for section in mask.sections() {
            let mut decimal = false;
            for part in section.parts() {
                match part {
                    FormatPart::DatePart(
                        DatePart::Hour
                        | DatePart::Hour2
                        | DatePart::Minute
                        | DatePart::Minute2
                        | DatePart::Second
                        | DatePart::Second2
                        | DatePart::SubSecond(_),
                    )
                    | FormatPart::Elapsed(_)
                    | FormatPart::AmPm(_) => {
                        if kind != MaskKind::Calendar {
                            kind = MaskKind::Time;
                        }
                    }
                    FormatPart::DatePart(_) => kind = MaskKind::Calendar,
                    FormatPart::DecimalPoint if !section.has_date_parts() => {
                        if decimal {
                            return None;
                        }
                        decimal = true;
                    }
                    FormatPart::Digit(_)
                    | FormatPart::GeneralNumber
                    | FormatPart::Fraction(_)
                    | FormatPart::TextPlaceholder
                        if kind == MaskKind::Invalid =>
                    {
                        kind = MaskKind::Number
                    }
                    _ => {}
                }
            }
        }
        Some(kind)
    })
    .unwrap_or(MaskKind::Invalid)
}
