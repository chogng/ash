use super::*;

#[test]
fn shared_rope_facts_keep_dense_utf16_coordinates_after_edits() {
    let names = (0..200)
        .map(|index| format!("café{index}"))
        .collect::<Vec<_>>();
    let declarations = names
        .iter()
        .map(|name| format!("fn {name}() {{ \"中文😀\"; }}"))
        .collect::<Vec<_>>();
    let source = declarations
        .iter()
        .map(|line| format!("// 😀\r\n{line}\r\n"))
        .collect::<String>();
    let mut document =
        SyntaxSession::open_shared(SyntaxLanguage::Rust, DocumentRevision::new(1), &source)
            .unwrap();
    for shift in 0..2 {
        let facts = document.facts_delta(4, None, &|| false).unwrap();
        let symbols = facts.delta.symbols.items;
        assert_eq!(symbols.len(), names.len());
        for (index, symbol) in symbols.iter().enumerate() {
            let row = index * 2 + 1 + shift;
            assert_eq!(symbol.name, names[index]);
            assert_eq!(
                symbol.range,
                [row, 0, row, declarations[index].encode_utf16().count()]
            );
            assert_eq!(
                symbol.selection_range,
                [row, 3, row, 3 + symbol.name.encode_utf16().count()]
            );
        }
        if shift == 0 {
            document
                .update(
                    DocumentRevision::new(2),
                    &[SyntaxEdit::insert(0, "// inserted😀\r\n")],
                )
                .unwrap();
        }
    }
}

#[test]
fn an_unobserved_response_does_not_advance_the_consumers_base() {
    let rev = DocumentRevision::new;
    let mut session =
        SyntaxSession::open_shared(SyntaxLanguage::Rust, rev(1), "fn start() {}\n").unwrap();
    session.facts_delta(4, None, &|| false).unwrap();
    let base = Some((rev(1), 4));
    for next in [2, 3] {
        session
            .update(rev(next), &[SyntaxEdit::insert(0, "// 😀\n")])
            .unwrap();
        let patch = session.facts_delta(4, base, &|| false).unwrap();
        assert_eq!(patch.base_revision, Some(rev(1)));
        assert_eq!(patch.edits.len(), (next - 1) as usize);
    }
    let reset = session
        .facts_delta(4, Some((rev(1), 8)), &|| false)
        .unwrap();
    assert_eq!(reset.base_revision, None);
    assert!(reset.edits.is_empty());
}
