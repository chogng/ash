use super::*;
use crate::word::Word;

#[test]
fn lookup_requires_a_unique_name_or_full_path() -> Result<()> {
    let names = |items: [&str; 2]| {
        items
            .map(str::to_owned)
            .into_iter()
            .enumerate()
            .map(|(i, name)| Ok((name, i)))
    };
    assert_eq!(
        lookup("Budget.xlsx", names(["Budget.xlsx", "BUDGET.XLSX"]))?,
        Lookup::Ambiguous
    );
    assert_eq!(
        lookup(
            "C:/Review/Budget.xlsx",
            names([r"C:\Draft\Budget.xlsx", r"C:\Review\Budget.xlsx"])
        )?,
        Lookup::Live(1)
    );
    assert_eq!(
        lookup("Review", names(["Review.pptx", "Review 2.pptx"]))?,
        Lookup::Closed
    );
    // A partial enumeration cannot establish that the first match is unique.
    let incomplete = [
        Ok(("Review.pptx".into(), 0)),
        Err(anyhow::anyhow!("closed")),
    ];
    assert!(lookup("Review.pptx", incomplete.into_iter()).is_err());
    Ok(())
}

#[test]
fn operations_cannot_retarget_a_pinned_document() -> Result<()> {
    let arguments = json!({"document":"Draft.pptx","edits":[
        {"document":"Draft.pptx","text":"first"},
        {"document":"Final.pptx","text":"second"}
    ]});
    let single = Tool {
        name: "format_text",
        arguments: &arguments,
        attachment: None,
    };
    assert!(single.for_document("Final.pptx").is_err());
    let batch = Tool {
        name: "edit_documents",
        ..single
    };
    assert_eq!(
        batch.for_document("Final.pptx")?.arguments,
        &arguments["edits"][1]
    );
    assert!(batch.for_document("Other.pptx").is_err());
    let duplicate = json!({"edits":[{"document":"A"},{"document":"A"}]});
    assert!(
        Tool {
            arguments: &duplicate,
            ..batch
        }
        .for_document("A")
        .is_err()
    );
    Ok(())
}

#[test]
fn status_does_not_select_a_document_or_change_the_read_allowlist() -> Result<()> {
    let mut session = Session::<Word>::new(None);
    let status = json!({"call":{"name":"document_status","arguments":{"documents":["Draft", ""]}}});
    assert_eq!(
        session.request(&status)?,
        json!({"kind":"items","documents":[
            {"document":"Draft","state":"closed"},{"document":"","state":"unknown"}
        ]})
    );
    for name in ["read_range", "read_presentation", "replace_text"] {
        let request = json!({"call":{"name":name,"arguments":{"document":"Draft"}}});
        assert!(session.request(&request).is_err());
    }
    let read = json!({"call":{"name":"read_document","arguments":{"document":"Draft"}}});
    assert_eq!(session.request(&read)?, json!({"kind":"closed"}));
    Ok(())
}
