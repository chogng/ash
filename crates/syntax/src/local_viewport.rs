//! Validate a token edit against its complete enclosing JS/TS statement.
//! A successful proof also permits publication of the shifted tree. Edited
//! nodes retain Tree-sitter's change flags for the next native reparse.
use super::*;

// Bound both the local grammar invocation and the shape walk. The previous
// binding path allowed up to 4 KiB of source plus 4 KiB of inserted text.
const MAX_STATEMENT_BYTES: usize = 8192;

pub(super) fn supported_statement(statement: Node<'_>, text: &Rope) -> bool {
    let declaration = if statement.kind() == "export_statement" {
        let Some(decl) = statement.child_by_field_name("declaration") else {
            return false;
        };
        decl
    } else {
        statement
    };
    let last = text.byte(declaration.end_byte() - 1);
    match declaration.kind() {
        "function_declaration" | "generator_function_declaration" | "class_declaration" => {
            last == b'}'
        }
        "lexical_declaration" | "variable_declaration" | "expression_statement" => {
            last == b';'
                && (declaration.start_position().row == declaration.end_position().row
                    || declaration
                        .named_child(0)
                        .and_then(|child| child.child_by_field_name("value"))
                        .is_some_and(|value| {
                            matches!(value.kind(), "arrow_function" | "function_expression")
                        }))
        }
        _ => false,
    }
}

fn supported_token(kind: &str, value: RopeSlice<'_>) -> bool {
    match kind {
        "identifier"
        | "property_identifier"
        | "shorthand_property_identifier"
        | "type_identifier" => value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'$')),
        "number" => value.bytes().all(|b| b.is_ascii_digit()),
        "string_fragment" => value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b' ' | b'-')),
        _ => false,
    }
}

// A complete JS/TS block comment has no escapes or nesting. An earlier close
// must intersect the replacement or straddle one of its seams (including a
// deletion). Check just that interval, even for a multi-megabyte comment.
fn preserves_block_comment(
    token: Node<'_>,
    old: &Rope,
    base: &Range<usize>,
    new: &Rope,
    current: &Range<usize>,
) -> bool {
    let body = token.start_byte() + 2;
    let end = token.end_byte();
    if base.start < body
        || base.end + 2 > end
        || old.byte_slice(token.start_byte()..body) != "/*"
        || old.byte(end - 2) != b'*'
        || old.byte(end - 1) != b'/'
    {
        return false;
    }
    // Preserve line terminators for automatic semicolon insertion.
    let changes_line = |slice: RopeSlice<'_>| {
        slice
            .chars()
            .any(|ch| matches!(ch, '\r' | '\n' | '\u{2028}' | '\u{2029}'))
    };
    let inserted = new.byte_slice(current.clone());
    if changes_line(old.byte_slice(base.clone())) || changes_line(inserted) {
        return false;
    }
    // The '*' in the opening delimiter cannot also start a close.
    let mut star = current.start > body && new.byte(current.start - 1) == b'*';
    for byte in inserted.bytes().chain([new.byte(current.end)]) {
        if byte == 0 || (star && byte == b'/') {
            return false;
        }
        star = byte == b'*';
    }
    true
}

impl SyntaxDocument {
    pub(crate) fn commit_checked_statement(&mut self, checked: Self, edits: &[SyntaxEdit]) {
        // This is the same edited tree that would be passed to the full
        // parser. Explicit invalidation still re-runs text-dependent queries.
        let edits = edits.iter().collect::<Vec<_>>();
        self.editor_cache
            .get_mut()
            .shift_baseline(&edits, &self.text, checked.tree.clone());
        self.text = checked.text;
        self.tree = checked.tree;
        self.injection_cache.get_mut().clear();
        self.revision = checked.revision;
    }

    pub(crate) fn checked_viewport_document(
        &self,
        text: &Rope,
        revision: DocumentRevision,
        base: Range<usize>,
        current: Range<usize>,
        cancelled: &impl Fn() -> bool,
    ) -> Result<Option<Self>, SyntaxError> {
        if !matches!(
            self.language,
            SyntaxLanguage::Javascript | SyntaxLanguage::Typescript
        ) || self.configuration.injections.is_some()
            || self.tree.root_node().has_error()
            || base.start != current.start
            || base.len() > MAX_STATEMENT_BYTES
            || current.len() > MAX_STATEMENT_BYTES
            || (base.len() == current.len()
                && self.text.byte_slice(base.clone()) == text.byte_slice(current.clone()))
        {
            return Ok(None);
        }
        // Anchor insertions to the preceding byte. Never assume that the
        // grammar gives an insertion at a token boundary to the same leaf.
        let root = self.tree.root_node();
        let anchor = if base.is_empty() {
            base.start.saturating_sub(1)
        } else {
            base.start
        };
        let Some(token) = root.descendant_for_byte_range(anchor, base.end) else {
            return Ok(None);
        };
        if token.child_count() != 0 || token.start_byte() > anchor || token.end_byte() < base.end {
            return Ok(None);
        }
        let comment = token.kind() == "comment";
        let statement = if comment {
            if !preserves_block_comment(token, &self.text, &base, text, &current) {
                return Ok(None);
            }
            token
        } else {
            let Some(statement) = root.child_with_descendant(token) else {
                return Ok(None);
            };
            statement
        };
        let start = statement.start_byte();
        let end = statement.end_byte() - base.len() + current.len();
        // Keep statement entry stable, including the first token of an
        // expression statement following automatic semicolon insertion.
        if !comment
            && (statement.byte_range().len() > MAX_STATEMENT_BYTES
                || end - start > MAX_STATEMENT_BYTES
                || token.start_byte() <= start
                || !supported_statement(statement, &self.text))
        {
            return Ok(None);
        }
        let token_end = token.end_byte() - base.len() + current.len();
        if !comment
            && (!supported_token(token.kind(), self.text.byte_slice(token.byte_range()))
                || !supported_token(token.kind(), text.byte_slice(token.start_byte()..token_end)))
        {
            return Ok(None);
        }

        let mut parser = Parser::new();
        parser
            .set_language(&self.tree.language())
            .map_err(|source| SyntaxError::Language {
                language: self.language,
                source,
            })?;
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        // The session already owns the accepted Rope. Shift just the tree.
        let mut tree = self.tree.clone();
        tree.edit(&InputEdit {
            start_byte: base.start,
            old_end_byte: base.end,
            new_end_byte: current.end,
            start_position: point_at(&self.text, base.start).into(),
            old_end_position: point_at(&self.text, base.end).into(),
            new_end_position: point_at(text, current.end).into(),
        });
        let Some(shifted) = tree.root_node().descendant_for_byte_range(start, end) else {
            return Ok(None);
        };
        if shifted.kind() != statement.kind() || shifted.byte_range() != (start..end) {
            return Ok(None);
        }
        if !comment {
            // Reparse the entire statement, including any enclosing signature.
            let fragment: Rope = text.byte_slice(start..end).into();
            let local = parse_cancellable(&mut parser, &fragment, None, cancelled)?;
            let root = local.root_node();
            if root.has_error()
                || root.child_count() != 1
                || !same_statement(shifted, root.child(0).unwrap(), start)
            {
                return Ok(None);
            }
        }
        if cancelled() {
            return Err(SyntaxError::ParseCancelled);
        }
        Ok(Some(Self {
            language: self.language,
            revision,
            text: text.clone(),
            parser,
            tree,
            configuration: Arc::clone(&self.configuration),
            limits: self.limits,
            editor_cache: RefCell::default(),
            injection_cache: RefCell::default(),
        }))
    }
}

pub(super) fn same_statement(old: Node<'_>, new: Node<'_>, offset: usize) -> bool {
    let mut a = old.walk();
    let mut b = new.walk();
    loop {
        let (x, y) = (a.node(), b.node());
        if x.kind_id() != y.kind_id()
            || x.grammar_id() != y.grammar_id()
            || x.child_count() != y.child_count()
            || x.start_byte() != offset + y.start_byte()
            || x.end_byte() != offset + y.end_byte()
            || a.field_id() != b.field_id()
            || x.is_extra() != y.is_extra()
        {
            return false;
        }
        if a.goto_first_child() {
            if !b.goto_first_child() {
                return false;
            }
            continue;
        }
        while !a.goto_next_sibling() {
            if !a.goto_parent() {
                return true;
            }
            if !b.goto_parent() {
                return false;
            }
        }
        if !b.goto_next_sibling() {
            return false;
        }
    }
}
