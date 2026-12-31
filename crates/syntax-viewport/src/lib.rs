//! Bounded, fail-closed recognition of self-contained ECMAScript statements.
//! The bundled Tree-sitter grammar remains authoritative for contextual
//! keywords, recovery and highlighting. No document text is retained here.

#[cfg(all(target_arch = "wasm32", feature = "wasm"))]
use wasm_bindgen::prelude::wasm_bindgen;

#[cfg(test)]
mod tests;

/// A recovered assignment needs stronger context checks than a declaration.
#[derive(Debug, PartialEq, Eq, Clone, Copy)]
#[cfg_attr(all(target_arch = "wasm32", feature = "wasm"), wasm_bindgen)]
pub enum Statement {
    Unsupported,
    Declaration,
    RecoveredAssignment,
    Return,
    BlockComment,
}

/// Only consume an entire, explicitly terminated statement or a standalone
/// block comment with its closing line. No escapes in strings, brackets,
/// regexp, interpolation or ASI.
/// Statements are ASCII. Block comments may contain Unicode.
#[cfg_attr(all(target_arch = "wasm32", feature = "wasm"), wasm_bindgen)]
pub fn classify(line: &str) -> Statement {
    Parser::new(line)
        .and_then(|mut parser| parser.statement())
        .unwrap_or(Statement::Unsupported)
}

/// The first word is the statement kind. Following triples are
/// (capture, start, end) in UTF-16 units. A kind without triples requires a
/// grammar query. Failure never returns partially parsed tokens.
#[cfg_attr(all(target_arch = "wasm32", feature = "wasm"), wasm_bindgen)]
pub fn parse_statement(line: &str) -> Box<[u16]> {
    let Some(mut parser) = Parser::new(line) else {
        return Box::new([Statement::Unsupported as u16]);
    };
    parser.tokens = Some(Vec::with_capacity(16));
    let Some(kind) = parser.statement() else {
        return Box::new([Statement::Unsupported as u16]);
    };
    let Some(mut tokens) = parser.tokens else {
        return Box::new([kind as u16]);
    };
    tokens[0] = kind as u16;
    tokens.into_boxed_slice()
}

#[derive(Clone, Copy)]
#[cfg_attr(all(target_arch = "wasm32", feature = "wasm"), wasm_bindgen)]
pub enum Capture {
    Keyword,
    Variable,
    Property,
    Operator,
    Number,
    String,
    Delimiter,
    Comment,
}

// Leave keyword, contextual, builtin and naming predicates to the query.
// Only lowercase-led names can be ordinary in both identifier positions.
fn ordinary(word: &[u8]) -> bool {
    const SPECIAL: &str = "arguments as async break case catch class console const continue
        debugger default delete do document else enum export extends false finally for from function
        get if implements import in instanceof interface let module new null of package private
        protected public require return set static super switch target this throw true try typeof
        undefined using var void while window with";
    word[0].is_ascii_lowercase()
        && !SPECIAL
            .split_ascii_whitespace()
            .any(|key| key.as_bytes() == word)
}

struct Parser<'a> {
    rest: &'a [u8],
    length: usize,
    tokens: Option<Vec<u16>>,
}

impl<'a> Parser<'a> {
    fn new(line: &'a str) -> Option<Self> {
        if line.len() > 4096 || line.as_bytes().contains(&0) {
            return None;
        }
        if line.is_ascii() {
            if line.len() > 1024 {
                return None;
            }
        } else if !line.trim_start_matches([' ', '\t']).starts_with("/*")
            || line.encode_utf16().count() > 1024
        {
            return None;
        }
        Some(Self {
            rest: line.as_bytes(),
            length: line.len(),
            tokens: None,
        })
    }

    fn offset(&self) -> u16 {
        (self.length - self.rest.len()) as u16
    }

    fn emit(&mut self, start: u16, kind: Capture) {
        let end = self.offset();
        if let Some(tokens) = self.tokens.as_mut() {
            // The editor's capture sweep merges adjacent equal styles, e.g.
            // the operators in "x&&!y" or the prefix in "!!ready".
            if matches!(kind, Capture::Operator)
                && let [.., tag, _, previous_end] = tokens.as_mut_slice()
                && *tag == Capture::Operator as u16
                && *previous_end == start
            {
                *previous_end = end;
                return;
            }
            tokens.extend_from_slice(&[kind as u16, start, end]);
        }
    }

    fn statement(&mut self) -> Option<Statement> {
        if let Some(tokens) = self.tokens.as_mut() {
            tokens.push(Statement::Unsupported as u16);
        }
        self.space();
        let start = self.offset();
        if let Some(body) = self.rest.strip_prefix(b"/*") {
            // A verified continuation may use a synthetic closing line.
            // Reject an earlier close in either form of the fragment.
            let end = body.windows(2).position(|pair| pair == b"*/")?;
            if !body[..end].contains(&b'\n') {
                return None;
            }
            self.rest = &body[end + 2..];
            if let Some(tokens) = self.tokens.as_mut() {
                // Everything before the comment is ASCII indentation.
                let length = std::str::from_utf8(&body[..end])
                    .ok()?
                    .encode_utf16()
                    .count();
                tokens.extend_from_slice(&[
                    Capture::Comment as u16,
                    start,
                    start + 4 + length as u16,
                ]);
            }
            self.space();
            return self.rest.is_empty().then_some(Statement::BlockComment);
        }
        let head = self.identifier()?;
        let kind = match head {
            b"const" | b"let" | b"var" => Statement::Declaration,
            b"return" => Statement::Return,
            _ => Statement::RecoveredAssignment,
        };
        if kind == Statement::RecoveredAssignment {
            self.variable(start, head)?;
        } else {
            self.emit(start, Capture::Keyword);
        }
        self.space();
        if kind != Statement::Return {
            let start = self.offset();
            let name = self.identifier()?;
            self.variable(start, name)?;
            self.space();
            self.punctuation(b'=', Capture::Operator)?;
            self.space();
        }
        if kind == Statement::RecoveredAssignment {
            self.number()?;
        } else {
            self.expression()?;
        }
        self.space();
        self.punctuation(b';', Capture::Delimiter)?;
        self.space();
        self.rest.is_empty().then_some(kind)
    }

    fn variable(&mut self, start: u16, word: &[u8]) -> Option<bool> {
        // A standalone query lacks the enclosing async/generator context.
        if matches!(word, b"await" | b"yield") {
            return None;
        }
        let ordinary = ordinary(word);
        if !ordinary {
            self.tokens = None;
        }
        self.emit(start, Capture::Variable);
        Some(ordinary)
    }

    fn punctuation(&mut self, byte: u8, kind: Capture) -> Option<()> {
        let start = self.offset();
        self.take(byte)?;
        self.emit(start, kind);
        Some(())
    }

    fn expression(&mut self) -> Option<()> {
        // No calls, regexps or groups. Limit prefixes and member accesses
        // independently of the number of operands.
        let mut logical = false;
        let mut nullish = false;
        for _ in 0..16 {
            let mut unary = false;
            for _ in 0..8 {
                let Some(prefix @ (b'!' | b'~')) = self.rest.first().copied() else {
                    break;
                };
                self.punctuation(prefix, Capture::Operator)?;
                self.space();
                unary = true;
            }
            let start = self.offset();
            let mut can_divide = true;
            match *self.rest.first()? {
                b'0'..=b'9' => self.number()?,
                quote @ (b'"' | b'\'') => {
                    self.rest = &self.rest[1..];
                    while let Some(&ch) = self.rest.first() {
                        if ch == quote {
                            break;
                        }
                        if ch == b'\\' || ch.is_ascii_control() {
                            return None;
                        }
                        self.rest = &self.rest[1..];
                    }
                    self.take(quote)?;
                    self.emit(start, Capture::String);
                }
                _ => {
                    let name = self.identifier()?;
                    // A keyword such as "typeof" can precede a regexp. Only
                    // accept a slash after an unambiguous value operand.
                    can_divide = self.variable(start, name)?;
                    for _ in 0..16 {
                        let separator = self.offset();
                        match self.rest {
                            [b'.', rest @ ..] | [b'?', b'.', rest @ ..] => self.rest = rest,
                            _ => break,
                        }
                        self.emit(separator, Capture::Delimiter);
                        let property = self.offset();
                        self.identifier()?;
                        self.emit(property, Capture::Property);
                    }
                }
            }
            self.space();
            let start = self.offset();
            match self.rest {
                // A unary expression cannot be the unparenthesized base.
                [b'*', b'*', ..] if unary => return None,
                // Consume the longest binary operator. Assignment suffixes,
                // unary prefixes and incomplete right operands fail on the
                // next iteration. ECMAScript requires parentheses to mix
                // nullish coalescing with logical AND or OR in either order.
                [b'?', b'?', rest @ ..] if !logical => {
                    nullish = true;
                    self.rest = rest;
                }
                [b'&', b'&', rest @ ..] | [b'|', b'|', rest @ ..] if !nullish => {
                    logical = true;
                    self.rest = rest;
                }
                [b'>', b'>', b'>', rest @ ..]
                | [b'=' | b'!', b'=', b'=', rest @ ..]
                | [b'=' | b'!' | b'<' | b'>', b'=', rest @ ..]
                | [b'<', b'<', rest @ ..]
                | [b'>', b'>', rest @ ..]
                | [b'*', b'*', rest @ ..]
                | [
                    b'+' | b'-' | b'*' | b'%' | b'<' | b'>' | b'&' | b'|' | b'^',
                    rest @ ..,
                ] => {
                    self.rest = rest;
                }
                [b'/', rest @ ..] if can_divide => self.rest = rest,
                _ => return Some(()),
            }
            self.emit(start, Capture::Operator);
            self.space();
        }
        None
    }

    fn number(&mut self) -> Option<()> {
        let start = self.offset();
        if self.rest.first() == Some(&b'0') && self.rest.get(1).is_some_and(u8::is_ascii_digit) {
            self.tokens = None;
        }
        self.digits()?;
        if self.rest.first() == Some(&b'.') {
            self.rest = &self.rest[1..];
            self.digits()?;
        }
        self.emit(start, Capture::Number);
        Some(())
    }

    fn digits(&mut self) -> Option<()> {
        let n = self
            .rest
            .iter()
            .take_while(|ch| ch.is_ascii_digit())
            .count();
        self.rest = &self.rest[n..];
        (n != 0).then_some(())
    }

    fn identifier(&mut self) -> Option<&'a [u8]> {
        let first = *self.rest.first()?;
        if !(first.is_ascii_alphabetic() || matches!(first, b'_' | b'$')) {
            return None;
        }
        let n = self
            .rest
            .iter()
            .take_while(|&&ch| ch.is_ascii_alphanumeric() || matches!(ch, b'_' | b'$'))
            .count();
        let (word, rest) = self.rest.split_at(n);
        self.rest = rest;
        Some(word)
    }

    fn space(&mut self) {
        while matches!(self.rest.first(), Some(b' ' | b'\t')) {
            self.rest = &self.rest[1..];
        }
    }

    fn take(&mut self, ch: u8) -> Option<()> {
        self.rest = self.rest.strip_prefix(&[ch])?;
        Some(())
    }
}
