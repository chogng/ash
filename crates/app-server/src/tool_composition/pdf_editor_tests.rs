use super::*;
use ash_async_utils::CancellationSource;

#[test]
fn preparation_requires_one_snapshot_and_bounded_reviewed_options() {
    let load = |value| serde_json::from_value::<PdfProcessOperation>(value).unwrap();
    let whole = json!({"x":0,"y":0,"width":1,"height":1});
    for operation in [
        json!({"kind":"inspectPrivacy"}),
        json!({"kind":"crop","bounds":null,"pages":[],"padding":144}),
        json!({"kind":"crop","bounds":whole,"pages":[1,2],"padding":0}),
        json!({"kind":"redact","regions":[{"page":1,"bounds":whole}]}),
        json!({"kind":"sanitize","remove":["actions","metadata"]}),
        json!({"kind":"compress","targetBytes":0,"allowLossy":false}),
    ] {
        let task = Task::new(load(operation.clone()), 1).unwrap();
        assert_eq!(task.write, operation["kind"] != "inspectPrivacy");
        assert!(Task::new(load(operation), 2).is_err());
    }
    for operation in [
        json!({"kind":"crop","bounds":null,"pages":[2,2],"padding":0}),
        json!({"kind":"crop","bounds":null,"pages":[1],"padding":145}),
        json!({"kind":"crop","bounds":whole,"pages":[0],"padding":0}),
        json!({"kind":"crop","bounds":whole,"pages":[],"padding":2}),
        json!({"kind":"redact","regions":[]}),
        json!({"kind":"redact","regions":[{"page":2001,"bounds":whole}]}),
        json!({"kind":"redact","regions":[{"page":1,"bounds":{"x":0.4,"y":0,"width":0.9,"height":0.4}}]}),
        json!({"kind":"sanitize","remove":[]}),
        json!({"kind":"sanitize","remove":["links","links"]}),
        json!({"kind":"compress","targetBytes":67108865,"allowLossy":false}),
    ] {
        assert!(
            Task::new(load(operation.clone()), 1).is_err(),
            "{operation}"
        );
    }
    assert!(
        serde_json::from_value::<PdfProcessOperation>(
            json!({"kind":"redact","regions":[],"path":"client.pdf"})
        )
        .is_err()
    );
}

#[test]
fn preparation_rejects_mismatched_or_incomplete_verification() {
    let verified = |operation, report| {
        let task = Task::new(serde_json::from_value(operation).unwrap(), 1).unwrap();
        task.verified(&serde_json::from_value(report).unwrap(), 1000, 600, 3)
    };
    let redact =
        json!({"kind":"redact","regions":[{"page":2,"bounds":{"x":0,"y":0,"width":1,"height":1}}]});
    assert!(!verified(redact.clone(), json!({"warnings":[]})));
    assert!(!verified(
        redact.clone(),
        json!({"warnings":[],"redaction":{"regions":1,"pages":[1]}})
    ));
    assert!(verified(
        redact,
        json!({"warnings":[],"redaction":{"regions":1,"pages":[2]}})
    ));
    let items = json!({"metadata":1,"attachments":0,"actions":0,"links":0,"annotations":0});
    let added = json!({"metadata":0,"attachments":1,"actions":0,"links":0,"annotations":0});
    assert!(!verified(
        json!({"kind":"sanitize","remove":["metadata"]}),
        json!({"warnings":[],"cleanup":{"before":items,"after":added}})
    ));
    let crop = json!({"warnings":[],"crop":{"selected":1,"changed":1,"blank":[]}});
    assert!(!verified(
        json!({"kind":"crop","bounds":null,"pages":[4],"padding":0}),
        crop.clone(),
    ));
    assert!(verified(
        json!({"kind":"crop","bounds":null,"pages":[3],"padding":0}),
        crop,
    ));
    assert!(!verified(
        json!({"kind":"sanitize","remove":["metadata"]}),
        json!({"warnings":[],"cleanup":{"before":items,"after":items}})
    ));
    let compression = json!({"input_bytes":1000,"output_bytes":600,"target_bytes":500,"attempts":2,"images":1,"lossy":true});
    assert!(!verified(
        json!({"kind":"compress","targetBytes":500,"allowLossy":false}),
        json!({"warnings":[],"compression":compression})
    ));
}

#[test]
fn reader_requires_the_exact_number_of_snapshots_and_bounded_fields() {
    use PdfProcessOperation::*;
    assert!(Task::new(Compare { offset: 0 }, 1).is_err());
    assert!(Task::new(Compare { offset: 0 }, 3).is_err());
    assert!(Task::new(Compare { offset: 10001 }, 2).is_err());
    assert!(Task::new(FormFields { offset: 0 }, 2).is_err());
    let field = |name: &str, value: &str| PdfFormValue {
        name: name.into(),
        value: value.into(),
    };
    let edits = |fields| Task::new(FillForm { fields }, 1);
    assert!(edits(vec![]).is_err());
    assert!(edits(vec![field("x", "1"), field("x", "2")]).is_err());
    assert!(edits(vec![field("", "1")]).is_err());
    assert!(edits(vec![field("x", &"z".repeat(4097))]).is_err());
    assert!(edits(vec![field("x", "")]).unwrap().write);
    let scan = |pages| {
        Task::new(
            MakeSearchable {
                pages,
                language: PdfOcrLanguage::Bilingual,
                include_mixed: false,
            },
            1,
        )
    };
    for pages in [
        vec![0],
        vec![1, 1],
        vec![MAX_PAGES + 1],
        (1..=101).collect(),
    ] {
        assert!(scan(pages).is_err());
    }
    assert!(scan(vec![]).is_ok());
    assert!(scan(vec![2, 1]).is_ok());
}

#[test]
fn page_plans_can_repeat_pages_but_must_use_every_declared_source() {
    let page = |source, page, rotation| PdfPlanPage::Page {
        source,
        page,
        rotation,
    };
    let blank = |width| PdfPlanPage::Blank { width, height: 400 };
    assert!(!valid_plan(&[], 1));
    assert!(!valid_plan(&[blank(300)], 1));
    assert!(!valid_plan(&[page(1, 1, 0)], 2));
    assert!(!valid_plan(&[page(2, 1, 0)], 1));
    assert!(!valid_plan(&[page(1, 1, 0), blank(14401)], 1));
    assert!(!valid_plan(&[page(1, 0, 0)], 1));
    assert!(!valid_plan(&[page(1, MAX_PAGES + 1, 0)], 1));
    assert!(!valid_plan(&[page(1, 1, 45)], 1));
    assert!(!valid_plan(&vec![page(1, 1, 0); MAX_PAGES as usize + 1], 1));
    assert!(valid_plan(
        &[page(2, 1, 90), blank(300), page(1, 1, 180), page(2, 1, 270)],
        2
    ));
}

#[test]
fn reader_rejects_mismatched_input_hashes_and_cancelled_results() {
    let stage = Stage {
        directory: staging_directory().unwrap(),
        revisions: vec![],
        hashes: vec!["a".repeat(64), "b".repeat(64)],
        input_bytes: 10,
        input_pages: None,
    };
    for value in [
        json!({"sha256":stage.hashes[0]}),
        json!({"sha256":stage.hashes[1], "revision_sha256":stage.hashes[0]}),
        json!({"sha256":stage.hashes[0], "revision_sha256":stage.hashes[0]}),
    ] {
        assert!(matches!(
            stage.read_result("compare", value),
            Err(PdfError::Conflict)
        ));
    }
    let cancellation = CancellationSource::new();
    let token = cancellation.token();
    stage.check(&token).unwrap();
    cancellation.cancel();
    assert!(matches!(stage.check(&token), Err(PdfError::Cancelled)));
}
