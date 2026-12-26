use super::Statement;
use super::classify;

#[test]
fn parses_whole_rows_with_explicit_boundaries() {
    for line in [
        "const a = 1;",
        " let a0=ctx.size + 42.5; ",
        "var $b = 'test';",
        "const A = x * y - 1;",
    ] {
        assert_eq!(classify(line), Statement::Declaration, "{line}");
    }
    assert_eq!(
        classify("pending item = 32;"),
        Statement::RecoveredAssignment
    );
}

#[test]
fn rejects_ambiguous_or_unbounded_rows() {
    for line in [
        "let x = 0",
        "const a=/*",
        "let a='oops;",
        "let a='\\n';",
        "let a=0;\n",
        "let a=π;",
        "let a=();",
        "let a=1;let b=2;",
        "var a=b/x;",
        "let x=1.;",
        "stray item=ctx.x;",
        "var a=x+;",
        "let x=`a`;",
        "return await + 1;",
        "return a.x * yield;",
        "var await=1;",
    ] {
        assert_eq!(classify(line), Statement::Unsupported, "{line}");
    }
    assert_eq!(
        classify(&format!("const a=x{};", ".y".repeat(17))),
        Statement::Unsupported
    );
    assert_eq!(
        classify(&format!("let a={}0;", "1+".repeat(16))),
        Statement::Unsupported
    );
    assert_eq!(
        classify(&format!("let a={}0;", "a".repeat(1024))),
        Statement::Unsupported
    );
}

#[test]
fn spans_require_an_unambiguous_capture_class() {
    for (source, expected) in [
        ("  let total = 42.5 ; ", ["let", "total", "=", "42.5", ";"]),
        ("pending item=2;", ["pending", "item", "=", "2", ";"]),
        ("var x = 'abc';", ["var", "x", "=", "'abc'", ";"]),
    ] {
        let spans = super::parse_statement(source);
        let parts: Vec<_> = spans[1..]
            .chunks_exact(3)
            .map(|span| &source[usize::from(span[1])..usize::from(span[2])])
            .collect();
        assert_eq!(parts, expected);
    }
    for source in [
        "var X=1;",
        "let a=01;",
        "let n=window;",
        "let a=2 + 03;",
        "let x=Console.bar;",
        "const console=3;",
        "return a=2;",
        "const z=3;/*",
        "let x='π';",
    ] {
        assert!(super::parse_statement(source).len() == 1, "{source}");
    }
}

#[test]
fn block_comment_offsets_and_limits_use_utf16() {
    let unit = "  /* 汉字\n🦀 */";
    assert_eq!(
        &*super::parse_statement(unit),
        &[
            Statement::BlockComment as u16,
            super::Capture::Comment as u16,
            2,
            unit.encode_utf16().count() as u16
        ]
    );
    let full = format!("/*{}\n */", "🦀".repeat(509));
    assert_eq!(classify(&full), Statement::BlockComment);
    assert_eq!(classify(&format!(" {full}")), Statement::Unsupported);
    assert_eq!(classify("/*\0\n*/"), Statement::Unsupported);
    assert_eq!(classify("let a='🦀';"), Statement::Unsupported);
}

#[test]
fn requires_a_complete_block_comment_with_an_unchanged_closing_line() {
    let unit = "  /* note\n * [body]\n */  ";
    assert_eq!(classify(unit), Statement::BlockComment);
    assert_eq!(
        &*super::parse_statement(unit),
        &[
            Statement::BlockComment as u16,
            super::Capture::Comment as u16,
            2,
            (unit.len() - 2) as u16
        ]
    );
    for line in [
        "/* note",
        "/* note */",
        "/* note\nend",
        "/* note */\nend */",
        "/* note\nend */ x();",
        "/* note\nend */ /* extra */",
        "/* note\nend */\n",
    ] {
        assert_eq!(classify(line), Statement::Unsupported, "{line}");
    }
}

#[test]
fn emits_ordered_expression_tokens_and_rejects_partial_results() {
    use super::Capture;
    let source = "  return cart.item.price * n + 2.5 - 'x'; ";
    let parsed = super::parse_statement(source);
    assert_eq!(parsed[0], Statement::Return as u16);
    let items: Vec<_> = parsed[1..]
        .chunks_exact(3)
        .map(|t| (t[0], &source[usize::from(t[1])..usize::from(t[2])]))
        .collect();
    assert_eq!(
        items,
        [
            (Capture::Keyword, "return"),
            (Capture::Variable, "cart"),
            (Capture::Delimiter, "."),
            (Capture::Property, "item"),
            (Capture::Delimiter, "."),
            (Capture::Property, "price"),
            (Capture::Operator, "*"),
            (Capture::Variable, "n"),
            (Capture::Operator, "+"),
            (Capture::Number, "2.5"),
            (Capture::Operator, "-"),
            (Capture::String, "'x'"),
            (Capture::Delimiter, ";"),
        ]
        .map(|(kind, text)| (kind as u16, text))
    );
    for source in [
        "return obj.;",
        "return obj.x +;",
        "return obj.x();",
        "return obj.x;//",
        "return a++b;",
        "return a +\nb;",
    ] {
        assert_eq!(
            &*super::parse_statement(source),
            &[Statement::Unsupported as u16],
            "{source}"
        );
    }
}
