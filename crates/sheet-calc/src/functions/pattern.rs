use crate::Result;
use crate::Value;
use regex_automata::Input;
use regex_automata::nfa::thompson;
use regex_automata::nfa::thompson::pikevm::Cache;
use regex_automata::nfa::thompson::pikevm::PikeVM;
use regex_automata::util::syntax;
use std::cell::RefCell;
use std::rc::Rc;

// A column commonly uses the same pattern for every row. Retain just one
// bounded program and its scratch space, never a workbook's input strings.
thread_local! {
    static LAST: RefCell<Option<Pattern>> = const { RefCell::new(None) };
}

struct Pattern {
    source: String,
    vm: PikeVM,
    cache: Cache,
}

// RE2 uses ASCII Perl classes and word boundaries even in Unicode text.
// Keep Unicode mode for literals, '.', negated classes and case folding.
fn syntax_for_sheet(source: &str) -> String {
    let mut result = String::with_capacity(source.len());
    let mut chars = source.chars();
    while let Some(c) = chars.next() {
        if c != '\\' {
            result.push(c);
            continue;
        }
        result.push_str(match chars.next() {
            Some('Q') => {
                let (literal, rest) = chars
                    .as_str()
                    .split_once(r"\E")
                    .unwrap_or((chars.as_str(), ""));
                for c in literal.chars() {
                    if r"\.+*?()|[]{}^$".contains(c) {
                        result.push('\\');
                    }
                    result.push(c);
                }
                chars = rest.chars();
                continue;
            }
            Some('d') => "[0-9]",
            Some('D') => "[^0-9]",
            Some('s') => r"[ \t\n\f\r]",
            Some('S') => r"[^ \t\n\f\r]",
            Some('w') => "[A-Za-z0-9_]",
            Some('W') => "[^A-Za-z0-9_]",
            Some('b') => r"(?-u:\b)",
            Some('B') => r"(?-u:\B)",
            Some(next) => {
                result.push('\\');
                result.push(next);
                continue;
            }
            None => "\\",
        });
    }
    result
}

impl Pattern {
    fn compile(source: String) -> Result<Self> {
        if source.encode_utf16().count() > 1024 {
            return Err("#VALUE!".into());
        }
        let vm = PikeVM::builder()
            .syntax(syntax::Config::new().nest_limit(128))
            .thompson(thompson::Config::new().nfa_size_limit(Some(256 * 1024)))
            .build(&syntax_for_sheet(&source))
            .map_err(|_| "#VALUE!")?;
        let nfa = vm.get_nfa();
        // The VM maintains capture slots for each active state.
        if nfa
            .states()
            .len()
            .saturating_mul(nfa.group_info().slot_len())
            > 262_144
        {
            return Err("#NUM!".into());
        }
        let cache = vm.create_cache();
        Ok(Self { source, vm, cache })
    }

    fn apply(&mut self, name: &str, input: &str, replacement: &str) -> Result<Value> {
        match name {
            "REGEXMATCH" => Ok(Value::Bool(self.vm.is_match(&mut self.cache, input))),
            "REGEXEXTRACT" => {
                let mut captures = self.vm.create_captures();
                self.vm.captures(&mut self.cache, input, &mut captures);
                if !captures.is_match() {
                    return Err("#N/A".into());
                }
                let group = usize::from(captures.group_len() > 1);
                let text = captures.get_group(group).map_or("", |span| &input[span]);
                Ok(Value::Text(text.into()))
            }
            "REGEXREPLACE" => {
                let mut output = String::new();
                let mut offset = 0;
                let mut units = 0;
                let mut append = |s: &str| -> Result<()> {
                    units += s.encode_utf16().count();
                    if units > 32767 {
                        return Err("#VALUE!".into());
                    }
                    output.push_str(s);
                    Ok(())
                };
                // Match on the original input so anchors and word boundaries
                // remain valid. RE2 also emits an empty match after a nonempty one.
                let mut start = 0;
                let mut captures = self.vm.create_captures();
                while start <= input.len() {
                    self.vm.captures(
                        &mut self.cache,
                        Input::new(input).span(start..input.len()),
                        &mut captures,
                    );
                    let Some(m) = captures.get_match() else { break };
                    start = m.end();
                    if m.is_empty() {
                        start += input[start..].chars().next().map_or(1, char::len_utf8);
                    }
                    append(&input[offset..m.start()])?;
                    offset = m.end();
                    // Spreadsheet templates use $&, $$ and at most two digits
                    // for a capture. A following literal is never part of its name.
                    let mut rest = replacement;
                    while let Some((literal, tail)) = rest.split_once('$') {
                        append(literal)?;
                        rest = tail;
                        let group = match tail.as_bytes().first() {
                            Some(b'$') => {
                                append("$")?;
                                rest = &tail[1..];
                                continue;
                            }
                            Some(b'&') => {
                                rest = &tail[1..];
                                0
                            }
                            Some(b'0'..=b'9') => {
                                let n = 1 + usize::from(
                                    tail.as_bytes().get(1).is_some_and(u8::is_ascii_digit),
                                );
                                rest = &tail[n..];
                                tail[..n].parse::<usize>().map_err(|_| "#VALUE!")?
                            }
                            _ => {
                                append("$")?;
                                continue;
                            }
                        };
                        if group >= captures.group_len() {
                            return Err("#VALUE!".into());
                        }
                        if let Some(span) = captures.get_group(group) {
                            append(&input[span])?;
                        }
                    }
                    append(rest)?;
                }
                append(&input[offset..])?;
                Ok(Value::Text(output.into()))
            }
            _ => Err("#NAME?".into()),
        }
    }
}

pub(super) fn evaluate(name: &str, args: &[Value]) -> Result<Value> {
    let [input, source, rest @ ..] = args else {
        return Err("#VALUE!".into());
    };
    let source = source.text();
    let replacement = rest.first().map(Value::text).unwrap_or_default();
    LAST.with_borrow_mut(|last| {
        let pattern = match last {
            Some(p) if p.source == source => p,
            slot => slot.insert(Pattern::compile(source)?),
        };
        let states = pattern.vm.get_nfa().states().len();
        let mut budget = 8_000_000usize;
        let mut apply = |value: &Value| {
            let text = value.text();
            budget = budget
                .checked_sub((text.len() + 1).saturating_mul(states))
                .ok_or("#NUM!")?;
            let result = pattern.apply(name, &text, &replacement)?;
            if let Value::Text(s) = &result {
                budget = budget.checked_sub(s.len()).ok_or("#NUM!")?;
            }
            Ok(result)
        };
        match input {
            Value::Array(rows) => rows
                .iter()
                .map(|row| row.iter().map(&mut apply).collect())
                .collect::<Result<Vec<_>>>()
                .map(|rows| Value::Array(Rc::new(rows))),
            scalar => apply(scalar),
        }
    })
}
