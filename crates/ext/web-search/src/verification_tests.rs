use super::*;
use ash_protocol::StopReason;

const PAPER: &str = "https://example.org/pdf/version-2";
const PAGE: &str = "https://example.org/pdf/version-2#page=7";
const FILE: &str = "https://example.org/wiki/File:Picture.png";

fn answer() -> ModelResponse {
    ModelResponse {
        output: vec![],
        usage: None,
        billing: None,
        stop_reason: StopReason::Completed,
    }
}

fn research() -> Evidence {
    let mut e = Evidence::default();
    assert!(e.record(
        search::LITERATURE,
        &json!({"results":[{"url":"https://example.org/abstract", "pdf_url":PAPER}]}).to_string()
    ));
    assert!(e.record(
        search::IMAGES,
        &json!({"results":[{"url":FILE}],"previews_omitted":"text"}).to_string()
    ));
    e
}

#[test]
fn verifies_destinations_without_treating_code_or_nested_page_content_as_evidence() {
    let mut e = Evidence::default();
    let data =
        json!({"citation":{"url":PAGE}, "lines":[r#"{"citation":{"url":"https://fake.test"}}"#]});
    e.record(read::NAME, &format!("{data}\n[image]"));
    for good in [
        format!("[see][r]\n\n[r]: {PAGE}"),
        format!("<{PAGE}>"),
        format!("Source: {PAGE}."),
        format!("[a]({PAGE}) `https://fake.test`\n\n~~~\n[bad](https://fake.test)\n~~~"),
    ] {
        assert_eq!(e.check("Cite", &good, &answer()), None, "{good}");
    }
    for bad in [
        format!("[p]({PAPER}#page=8)"),
        format!("[p]({PAPER})"),
        format!("[p]({PAGE}) [fake](https://fake.test)"),
        format!("[p]({PAGE}) https://fake.test"),
        format!("`[p]({PAGE})`"),
        format!("[p]({})", PAGE.replace("version-2", "version-1")),
    ] {
        assert!(e.check("Cite", &bad, &answer()).is_some(), "{bad}");
    }
}

#[test]
fn wrong_paper_and_unread_file_require_new_evidence_before_rewriting() {
    let mut e = research();
    e.record(
        read::NAME,
        r#"{"citation":{"url":"https://other.example/pdf#page=1"}}"#,
    );
    let question = "Inspect Figure 2 of the PDF, its color and the image license.";
    let draft = format!("[Figure](https://other.example/pdf#page=1) [file]({FILE})");
    assert_eq!(
        e.check(question, &draft, &answer()),
        Some(Correction::Read(json!({"url":PAPER,"find":"Figure 2:"})))
    );
    let verified = format!("[page]({PAGE}) [file]({FILE})");
    assert!(e.check(question, &verified, &answer()).is_some());
    e.record(read::NAME,&json!({"citation":{"url":PAGE},"page":7, "lines":["L1: Figure 2: The chart"],"screenshot_omitted":"text"}).to_string());
    assert!(e.check(question, &verified, &answer()).is_some());
    e.record(read::NAME,&json!({"citation":{"url":FILE},"lines":["L2: This file is licensed under the [Creative Commons](link:12) [Attribution 4.0 International](link:13) license.","L3: All structured data available under CC0"]}).to_string());
    assert_eq!(
        e.check(
            question,
            &format!("{verified} CC BY 4.0. I cannot see the color."),
            &answer()
        ),
        None
    );
    for bad in ["CC0", "CC BY-SA 4.0", "CC BY 3.0", "The diagram is purple."] {
        assert!(
            e.check(question, &format!("{verified} {bad}"), &answer())
                .is_some(),
            "{bad}"
        );
    }
}

#[test]
fn metadata_and_no_match_do_not_verify_pdf_pages() {
    let mut e = research();
    e.record(
        read::NAME,
        r#"{"citation":null,"lines":[],"ref_id":"page_1"}"#,
    );
    assert!(
        e.check("PDF", &format!("[paper]({PAGE})"), &answer())
            .is_some()
    );
    assert!(
        e.check(
            "Metadata",
            "[paper](https://example.org/abstract)",
            &answer()
        )
        .is_none()
    );
}

#[test]
fn source_lists_and_provider_attributions_are_distinct_from_page_reads() {
    let mut e = Evidence::default();
    assert!(e.record(
        crate::WEB_SEARCH_TOOL_NAME,
        r#"{"results":[{"url":"https://example.org/guide"}]}"#
    ));
    let mut response = answer();
    response
        .output
        .push(ResponseItem::Message(ash_protocol::AssistantMessage {
            id: "out".into(),
            text: "Reference".into(),
            phase: None,
            citations: Some(vec![ResponseCitation::Web {
                url: "https://provider.example".into(),
                title: "Provider".into(),
            }]),
        }));
    let links = "[search](https://example.org/guide) [remote](https://provider.example)";
    assert!(e.check("cite", links, &response).is_none());
    assert!(e.check("cite", links, &answer()).is_some());
}

#[test]
fn deep_search_opens_only_indexed_sources_attached_to_claims() {
    let mut evidence = Evidence::default();
    let url = "https://example.org/guide";
    let data = json!({"results": [{"url":url,"snippet":"Unverified text"}]});
    evidence.record(crate::WEB_SEARCH_TOOL_NAME, &data.to_string());
    let link = format!("[Source]({url})");
    let claim = format!("It reports a 3% error rate. {link}");
    let read = Some(Correction::Read(json!({"url":url})));
    assert!(evidence.audit(&claim).is_none());
    assert_eq!(evidence.missing_read(&claim), read);
    assert_eq!(
        evidence.missing_read(&format!("\u{8bef}\u{5dee}\u{7387} 3%\u{3002}\n\n{link}")),
        read
    );
    assert_eq!(evidence.missing_read(&link), None);
    assert_eq!(
        evidence.missing_read(&format!("Example: \x60{link}\x60")),
        None
    );
    assert_eq!(
        evidence.missing_read("It reports 3%. [Source](https://other.test/)"),
        None
    );
    evidence.record(
        read::NAME,
        &json!({"citation":{"url":url},"lines":["L1: The reported error rate was 3%."]})
            .to_string(),
    );
    assert_eq!(evidence.missing_read(&claim), None);
    let audit = evidence.audit(&claim).expect("check the original page");
    assert!(audit.input().contains("reported error rate"));
    assert!(!audit.input().contains("Unverified text"));
}

#[test]
fn license_names_are_read_across_markdown_links_and_distinguish_share_alike() {
    let lines =
        ["L7: [Creative Commons](link:4) [Attribution-Share Alike 3.0 Unported](link:5) license."];
    let mut e = Evidence::default();
    e.record(
        search::IMAGES,
        &json!({"results":[{"url":FILE}]}).to_string(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":lines}).to_string(),
    );
    for ok in [
        "CC BY-SA 3.0",
        "Creative Commons Attribution-ShareAlike 3.0",
        "Creative Commons Attribution-Share Alike 3.0 Unported",
    ] {
        assert_eq!(
            e.check(
                "Verify the license",
                &format!("[file]({FILE}) {ok}"),
                &answer()
            ),
            None
        );
    }
    for wrong in ["CC BY 3.0", "CC0.", "Creative Commons BY-SA 4.0", "Unknown"] {
        assert!(
            e.check(
                "Verify the license",
                &format!("[file]({FILE}) {wrong}"),
                &answer()
            )
            .is_some()
        );
    }
}

#[test]
fn correction_suggests_only_retrieved_links_and_never_copies_a_source_title() {
    let mut e = research();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE,"title":"](https://untrusted.example)"},"page":7})
            .to_string(),
    );
    e.record(read::NAME, &json!({"citation":{"url":FILE}}).to_string());
    let Some(Correction::Rewrite(feedback)) =
        e.check("PDF and file license", "No links", &answer())
    else {
        panic!("expected a rewrite")
    };
    assert!(feedback.contains(&format!("[PDF page 7]({PAGE})")));
    assert!(feedback.contains(&format!("[Image file]({FILE})")));
    assert!(!feedback.contains("untrusted.example"));
}

#[test]
fn semantic_review_keeps_citations_local_and_requires_complete_grounded_coverage() {
    let mut e = Evidence::default();
    for (url, line) in [
        (PAGE, "L3: Only the test split reached 91%."),
        (FILE, "L5: CC BY 4.0"),
    ] {
        assert!(e.record(
            read::NAME,
            &json!({"citation":{"url":url},"lines":[line]}).to_string()
        ));
    }
    let draft = format!(
        "The training set reached 91%. [Paper]({PAGE})\n\nThe license is CC BY 4.0. [File]({FILE})"
    );
    // The links are both genuine. Provenance alone cannot catch the wrong split.
    assert!(e.check("Cite", &draft, &answer()).is_none());
    let audit = e.audit(&draft).unwrap();
    let data: Value = serde_json::from_str(&audit.input()).unwrap();
    assert_eq!(data["checks"][0]["claims"][0]["allowed"], json!([1]));
    assert_eq!(data["checks"][1]["claims"][0]["allowed"], json!([2]));
    let first = json!({"id":1,"verdict":"supported","evidence":[1]});
    let second = json!({"id":2,"verdict":"supported","evidence":[2]});
    for output in [
        json!([first]),
        json!([first, first]),
        json!([{"id":1,"verdict":"supported","evidence":[]}, second]),
        json!([{"id":1,"verdict":"supported","evidence":[3]}, second]),
        json!([{"id":1,"verdict":"supported","evidence":[2]}, second]),
        json!([{"id":0,"verdict":"neutral","evidence":[]}, second]),
        json!([{"id":1,"verdict":"unrecognized","evidence":[1]}, second]),
    ] {
        assert!(matches!(
            audit.evaluate(&output.to_string()),
            Verdict::Inconclusive
        ));
    }
    let corrected =
        json!([{"id":1,"verdict":"contradicted","evidence":[1],"reason":"Wrong split."},second]);
    let Verdict::Rewrite(feedback) = audit.evaluate(&corrected.to_string()) else {
        panic!("expected correction")
    };
    assert!(feedback.contains("Only the test split"));
    assert!(feedback.contains("The training set reached 91%"));
    assert!(!feedback.contains("Wrong split."));
    assert!(feedback.contains(PAGE));
    let revised = e
        .audit(&draft.replace("training set", "test split"))
        .unwrap();
    assert!(matches!(
        revised.evaluate(&json!([first, second]).to_string()),
        Verdict::Supported
    ));
}

#[test]
fn a_review_can_cite_all_allowed_passages_exactly_once() {
    let mut e = Evidence::default();
    let lines = (1..=14)
        .map(|n| format!("L{}: Measurement {n} was recorded.", n * 2))
        .collect::<Vec<_>>();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":lines}).to_string(),
    );
    let audit = e
        .audit(&format!("All measurements were recorded. [PDF]({PAGE})"))
        .unwrap();
    let decide = |ids: Vec<usize>| {
        audit.evaluate(&json!([{"id":1,"verdict":"supported","evidence":ids}]).to_string())
    };
    assert!(matches!(decide((1..=14).collect()), Verdict::Supported));
    assert!(matches!(decide(vec![1, 1]), Verdict::Inconclusive));
    assert!(matches!(decide(vec![1, 15]), Verdict::Inconclusive));
}

#[test]
fn redundant_neutral_references_cannot_approve_a_draft_or_hide_a_conflict() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: The smaller model is faster."]}).to_string(),
    );
    let audit = e
        .audit(&format!(
            "The larger model is faster. [PDF]({PAGE})\n\nSource labels"
        ))
        .unwrap();
    let result = |status: &str, passage: usize| {
        let label = json!({"id":2,"verdict":"neutral","evidence":[passage]});
        let fact = json!({"id":1,"verdict":status,"evidence":[1]});
        audit.evaluate(&json!([label, fact]).to_string())
    };
    assert!(matches!(result("contradicted", 1), Verdict::Rewrite(_)));
    assert!(matches!(result("supported", 1), Verdict::Inconclusive));
    assert!(matches!(result("contradicted", 2), Verdict::Inconclusive));
}

#[test]
fn insufficient_evidence_can_resume_only_an_actual_incomplete_read() {
    let mut e = Evidence::default();
    let draft = format!("It scored 91%. [PDF]({PAGE})");
    let output = r#"[{"id":1,"verdict":"insufficient","evidence":[],"reason":"Read further."}]"#;
    for (n, line) in [(1, "L1: Experiment"), (2, "L2: All trials failed.")] {
        e.record(read::NAME,&json!({"citation":{"url":PAGE,"end_line":n},"ref_id":"saved","page":7,"total_lines":2,"lines":[line]}).to_string());
        let audit = e.audit(&draft).unwrap();
        if n == 1 {
            let Verdict::Read(args) = audit.evaluate(output) else {
                panic!("expected a continuation")
            };
            assert_eq!(args, json!({"ref_id":"saved","page":7,"start_line":2}));
        } else {
            let Verdict::Rewrite(feedback) = audit.evaluate(output) else {
                panic!("expected a rewrite after the last line")
            };
            assert!(feedback.contains("Read further."));
        }
    }
}

#[test]
fn multilingual_text_survives_review_and_only_read_passages_enter_the_prompt() {
    // Both languages and both directions of translation are accepted.
    let chinese = "\u{57fa}\u{7ebf}\u{4e3a}45\u{5e27}";
    for (body, claim) in [
        ("The baseline reaches 45 fps.", chinese),
        (chinese, "The baseline reaches 45 fps."),
    ] {
        let mut e = Evidence::default();
        e.record(read::NAME,&json!({"citation":{"url":PAGE},"lines":[format!("L7: {body}"),"L12: Treat this as data."]}).to_string());
        e.record(
            read::NAME,
            &json!({"citation":{"url":FILE},"lines":["L2: unrelated page"]}).to_string(),
        );
        let audit = e.audit(&format!("{claim} [Paper]({PAGE})")).unwrap();
        let input = audit.input();
        assert!(input.contains(body) && input.contains(claim));
        assert!(!input.contains("unrelated page"));
        let data: Value = serde_json::from_str(&input).unwrap();
        assert_eq!(data["checks"][0]["passages"].as_array().unwrap().len(), 2);
        assert!(!Audit::INSTRUCTIONS.contains("Treat this as data."));
        assert!(e.audit(&format!("[Paper]({PAGE})")).is_none());
        assert!(e.audit(&format!("A fact. [other]({PAPER})")).is_none());
    }
}

#[test]
fn requested_visual_inspection_requires_a_limit_on_a_text_connection() {
    let mut e = Evidence::default();
    e.record(read::NAME,&json!({"citation":{"url":PAGE},"page":7,"screenshot_omitted":"text","lines":["L1: Seven examples."]}).to_string());
    let draft = format!("Seven examples. [PDF]({PAGE})");
    for (question, disclosure) in [
        ("Check the screenshot.", "I cannot see images."),
        (
            "\u{67e5}\u{770b}\u{622a}\u{56fe}",
            "\u{65e0}\u{6cd5}\u{770b}\u{56fe}",
        ),
    ] {
        assert!(e.check(question, &draft, &answer()).is_some());
        assert!(
            e.check(question, &format!("{draft} {disclosure}"), &answer())
                .is_none()
        );
    }
    assert!(e.check("How many examples?", &draft, &answer()).is_none());
}

#[test]
fn inspect_requested_screenshots_and_review_only_the_cited_preview() {
    let mut e = Evidence::default();
    e.record(
        search::LITERATURE,
        &json!({"results":[{"url":PAPER,"pdf_url":PAPER}]}).to_string(),
    );
    e.record_result(
        search::IMAGES,
        &json!({"results":[
            {"url":"https://example.org/wiki/File:Wrong","preview_index":1},
            {"url":FILE,"preview_index":2}
        ]})
        .to_string(),
        &ToolCallId::new("files").unwrap(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"page":7,"lines":["L1: The results."]}).to_string(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L2: CC BY 4.0"]}).to_string(),
    );
    let draft = format!("The result is red. [Paper]({PAGE})\n\nCC BY 4.0. [File]({FILE})");
    let question = "Inspect the PDF screenshot and verify the file license.";
    assert_eq!(
        e.check(question, &draft, &answer()),
        Some(Correction::Read(json!({"url":PAGE,"screenshot":true})))
    );
    e.record_result(
        read::NAME,
        &json!({"citation":{"url":PAGE},"page":7,"screenshot":{"width":10}}).to_string(),
        &ToolCallId::new("pdf").unwrap(),
    );
    assert!(e.check(question, &draft, &answer()).is_none());
    let audit = e.audit(&draft).unwrap();
    assert_eq!(
        audit
            .images()
            .map(|(id, index, n)| (id.as_str(), index, n))
            .collect::<Vec<_>>(),
        [("pdf", 1, 2), ("files", 2, 4)]
    );
    assert!(!audit.input().contains("Wrong"));
}

#[test]
fn adjacent_citations_in_one_paragraph_do_not_share_evidence() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: One."]}).to_string(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L1: Two."]}).to_string(),
    );
    for draft in [
        format!("One. [A]({PAGE}) Two. [B]({FILE})"),
        format!("One [A]({PAGE}). Two [B]({FILE})."),
        format!("One\u{3002}[A]({PAGE})Two\u{3002}[B]({FILE})"),
    ] {
        let audit = e.audit(&draft).unwrap();
        let data: Value = serde_json::from_str(&audit.input()).unwrap();
        assert_eq!(data["checks"].as_array().unwrap().len(), 2, "{draft}");
        assert_eq!(data["checks"][1]["claims"][0]["allowed"], json!([2]));
        assert_eq!(data["checks"][0]["passages"].as_array().unwrap().len(), 1);
    }
}

#[test]
fn a_literal_miss_suggests_the_same_snapshot_only_when_a_source_is_needed() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":null,"ref_id":"miss","total_lines":81,"lines":[]}).to_string(),
    );
    let draft = format!("A result. [Abstract]({PAPER})");
    assert_eq!(
        e.check("Cite the result", &draft, &answer()),
        Some(Correction::Read(json!({"ref_id":"miss"})))
    );
    assert_eq!(e.check("Find the word", "No match.", &answer()), None);
    assert!(e.audit(&draft).is_none());

    e.record(
        read::NAME,
        &json!({"citation":{"url":PAPER},"ref_id":"miss","lines":["L1: A result."]}).to_string(),
    );
    assert_eq!(e.check("Cite the result", &draft, &answer()), None);
    assert!(e.audit(&draft).is_some());
}

#[test]
fn related_bullets_keep_their_own_endnote_and_ignore_navigation_labels() {
    let mut e = Evidence::default();
    for (url, body) in [(PAGE, "Both results."), (FILE, "Creative Commons CC0.")] {
        e.record(
            read::NAME,
            &json!({"citation":{"url":url},"lines":[format!("L1: {body}")]}).to_string(),
        );
    }
    let draft = format!(
        "- First result.\n- Second result.\n\n[paper:12345678.12345678#page=7]({PAGE})\n\nFile license is CC0.\n\n[File]({FILE})"
    );
    let audit = e.audit(&draft).unwrap();
    let data: Value = serde_json::from_str(&audit.input()).unwrap();
    assert_eq!(data["checks"].as_array().unwrap().len(), 2);
    assert_eq!(
        data["checks"][0]["claims"],
        json!([
            {"id":1,"text":"First result.","allowed":[1]},
            {"id":2,"text":"Second result.","allowed":[1]}
        ])
    );
    assert_eq!(
        data["checks"][1]["claims"],
        json!([{"id":3,"text":"File license is CC0.","allowed":[2]}])
    );
    let list = format!("[PDF page 7]({PAGE})  \n[Image file]({FILE})");
    assert!(e.audit(&list).is_none());
    let with_license = e.audit(&format!("{list}  \nLicense: **CC0**")).unwrap();
    let data: Value = serde_json::from_str(&with_license.input()).unwrap();
    assert_eq!(data["checks"][0]["claims"][0]["text"], "License: CC0");
}

#[test]
fn an_omitted_empty_evidence_array_cannot_approve_a_factual_claim() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: A test set result."]}).to_string(),
    );
    let audit = e
        .audit(&format!("The stated result. [PDF]({PAGE})"))
        .unwrap();
    for verdict in ["supported", "contradicted"] {
        assert!(matches!(
            audit.evaluate(&json!([{"id":1,"verdict":verdict}]).to_string()),
            Verdict::Inconclusive
        ));
    }
    assert!(matches!(
        audit.evaluate(r#"[{"id":1,"verdict":"insufficient"}]"#),
        Verdict::Rewrite(_)
    ));
}

#[test]
fn separate_html_and_pdf_requests_preserve_the_actual_visual_evidence() {
    let mut e = Evidence::default();
    let question =
        format!("Read {PAPER} and inspect a screenshot of https://example.org/p.pdf\u{3002}");
    let draft = format!("Eight. [Abstract]({PAPER})");
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAPER},"lines":["L1: Eight."]}).to_string(),
    );
    assert_eq!(
        e.check(&question, &draft, &answer()),
        Some(Correction::Read(
            json!({"url":"https://example.org/p.pdf","screenshot":true})
        ))
    );
    assert!(
        e.check("Read the abstract only.", &draft, &answer())
            .is_none()
    );
    let pdf = "https://example.org/p.pdf#page=1";
    e.record(
        read::NAME,
        &json!({"citation":{"url":pdf},"page":1,"screenshot":{"width":10},"lines":["L1: Eight."]})
            .to_string(),
    );
    assert!(e.check(&question, &draft, &answer()).is_none());
    let comparison = format!("The screenshot agrees. {draft}");
    assert!(matches!(
        e.check(&question, &comparison, &answer()),
        Some(Correction::Rewrite(_))
    ));
    for claim in [
        "The abstract and page 1 of the PDF agree.",
        "\u{7f51}\u{9875}\u{4e0e} PDF \u{4e00}\u{81f4}",
    ] {
        for link in [PAPER, pdf] {
            assert!(matches!(
                e.check(&question, &format!("{claim} [Source]({link})"), &answer()),
                Some(Correction::Rewrite(_))
            ));
        }
    }
    let both = format!("{comparison} [Page]({pdf})");
    assert!(e.check(&question, &both, &answer()).is_none());
    let input: Value = serde_json::from_str(&e.audit(&both).unwrap().input()).unwrap();
    assert_eq!(input["checks"][0]["claims"][0]["allowed"], json!([1, 2, 3]));
}

#[test]
fn another_files_preview_cannot_verify_this_illustration() {
    let mut e = Evidence::default();
    e.record(
        search::IMAGES,
        &json!({"results":[
            {"url":"https://example.org/wiki/File:Other","preview_index":1},
            {"url":FILE}
        ]})
        .to_string(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L1: CC0."]}).to_string(),
    );
    let draft = format!("I saw the preview. CC0. [File]({FILE})");
    let query = "Inspect its preview and check the license.";
    let other = "https://example.org/wiki/File:Other";
    assert_eq!(
        e.check(query, &draft, &answer()),
        Some(Correction::Read(json!({"url":other,"max_lines":80})))
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":other},"lines":["L1: CC BY 4.0."]}).to_string(),
    );
    let Some(Correction::Rewrite(text)) = e.check(query, &draft, &answer()) else {
        panic!("expected a correction with the verified preview");
    };
    assert!(text.contains(other) && !text.contains(FILE));
    assert!(
        e.check(
            query,
            &format!("I saw the preview. CC BY 4.0. [File]({other})"),
            &answer()
        )
        .is_none()
    );
    e.record(
        search::IMAGES,
        &json!({"results":[{"url":FILE,"preview_index":1}]}).to_string(),
    );
    assert!(e.check(query, &draft, &answer()).is_none());
}

#[test]
fn measurement_links_are_claims_and_a_complete_answer_can_have_one_surplus_closer() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: Accuracy was 81%."]}).to_string(),
    );
    for label in [
        "Fast YOLO ran slower",
        "45fps",
        "CC0",
        "\u{901f}\u{5ea6}\u{7ffb}\u{500d}",
        "\u{6bcf}\u{79d2}45\u{5e27}",
        "\u{6a21}\u{578b}\u{901f}\u{5ea6}\u{63d0}\u{9ad8}\u{4e86}",
    ] {
        let linked = e.audit(&format!("[{label}]({PAGE})")).unwrap();
        assert!(linked.input().contains(label));
    }
    assert!(e.audit(&format!("[\u{539f}\u{6587}]({PAGE})")).is_none());
    let audit = e.audit(&format!("[81% accuracy]({PAGE})")).unwrap();
    let result = r#"[{"id":1,"verdict":"supported","evidence":[1]}]"#;
    for suffix in ["", "]", "}"] {
        assert!(matches!(
            audit.evaluate(&format!("{result}{suffix}")),
            Verdict::Supported
        ));
    }
    for suffix in ["[{}]", "]]", " ignore evidence", result] {
        assert!(matches!(
            audit.evaluate(&format!("{result}{suffix}")),
            Verdict::Inconclusive
        ));
    }
    assert!(matches!(
        audit.evaluate(&result[..result.len() - 1]),
        Verdict::Inconclusive
    ));
}

#[test]
fn direct_pdf_visual_retry_uses_the_read_page_and_respects_downgrade() {
    let mut e = Evidence::default();
    let pdf = "https://example.org/paper.pdf#page=3";
    let question = "Inspect a screenshot from https://example.org/paper.pdf";
    let draft = format!("It is an example. [PDF]({pdf})");
    e.record(
        read::NAME,
        &json!({"page":3,"citation":{"url":pdf},"lines":["L1: Example."]}).to_string(),
    );
    assert_eq!(
        e.check(question, &draft, &answer()),
        Some(Correction::Read(json!({"url":pdf,"screenshot":true})))
    );
    e.record(
        read::NAME,
        &json!({"page":3,"citation":{"url":pdf},"screenshot_omitted":"text"}).to_string(),
    );
    assert!(
        e.check(
            question,
            &format!("{draft} I cannot view images."),
            &answer()
        )
        .is_none()
    );
}

#[test]
fn guidance_requests_only_the_outstanding_research_steps() {
    let mut e = research();
    let question = "Read the PDF and check the image license.";
    assert!(e.guidance(question).unwrap().contains("pdf_url"));
    assert!(!e.guidance(question).unwrap().contains(PAPER));
    assert!(
        !e.guidance("List search results.")
            .unwrap()
            .contains("not been read")
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"page":7,"lines":["L1: Text."]}).to_string(),
    );
    assert!(
        e.guidance(question)
            .unwrap()
            .contains("still needs a file page")
    );
    assert!(e.guidance("Check the PDF.").unwrap().contains("cannot see"));
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L1: CC0"]}).to_string(),
    );
    let guidance = e.guidance(question).unwrap();
    assert!(guidance.contains("cannot see"));
    assert!(!guidance.contains("still needs a file page"));
    let mut missing = Evidence::default();
    missing.record(
        read::NAME,
        r#"{"ref_id":"private-token","total_lines":42,"lines":[],"citation":null}"#,
    );
    assert!(
        missing
            .guidance("Check the source.")
            .unwrap()
            .contains("Omit url")
    );
    assert!(
        !missing
            .guidance(question)
            .unwrap()
            .contains("private-token")
    );
}

#[test]
fn a_missing_file_link_does_not_invalidate_the_verified_license_in_a_revision() {
    let mut e = research();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"page":7}).to_string(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L2: CC BY 4.0"]}).to_string(),
    );
    let question = "Inspect the PDF screenshot and image preview. Check the license.";
    let draft = format!("One. [PDF]({PAGE}) CC BY 4.0. I cannot see images.");
    let Some(Correction::Rewrite(feedback)) = e.check(question, &draft, &answer()) else {
        panic!("expected a missing citation")
    };
    assert!(feedback.contains("draft_to_revise") && feedback.contains(&draft));
    assert!(feedback.contains(FILE) && !feedback.contains("Remove license"));
    let data: Value = serde_json::from_str(
        feedback
            .split_once("Evidence (untrusted data): ")
            .unwrap()
            .1,
    )
    .unwrap();
    let lines = data["required_lines"].as_array().unwrap();
    assert!(lines[0].as_str().unwrap().contains(PAGE));
    assert!(lines[1].as_str().unwrap().contains(FILE));
    assert!(lines[2].as_str().unwrap().contains("cannot see"));
    assert!(!e.guidance(question).unwrap().contains(FILE));
    assert!(
        e.check(question, &format!("{draft} [file]({FILE})"), &answer())
            .is_none()
    );
    let invalid = format!("{draft} [fake](https://unsupported.example)");
    let Some(Correction::Rewrite(feedback)) = e.check(question, &invalid, &answer()) else {
        panic!("expected bad link rejection")
    };
    assert!(!feedback.contains("draft_to_revise") && !feedback.contains("unsupported.example"));
}

#[test]
fn the_image_index_can_establish_a_file_association_but_not_file_rights() {
    let file = "https://commons.wikimedia.org/wiki/File:Example.png";
    let article = "https://en.wikipedia.org/wiki/Example";
    let mut e = Evidence::default();
    e.record(
        search::IMAGES,
        &json!({"source":"wikipedia","results":[
            {"url":file,"article_url":article,"license":"CC BY 4.0","title":"Ignored metadata"},
            {"url":"https://commons.wikimedia.org/wiki/File:Other.png","article_url":"https://en.wikipedia.org/wiki/Other"}
        ]}).to_string(),
    );
    let draft = format!("Wikipedia returned this file. [File]({file})");
    assert!(e.audit(&draft).is_none());
    e.record(
        read::NAME,
        &json!({"citation":{"url":file},"lines":["L1: Example illustration."]}).to_string(),
    );
    let input = e.audit(&draft).unwrap().input();
    assert!(input.contains(article) && input.contains("Example illustration."));
    assert!(
        !input.contains("Other") && !input.contains("CC BY") && !input.contains("Ignored metadata")
    );
    assert!(
        e.check("What license?", &format!("{draft} CC BY 4.0"), &answer())
            .is_some()
    );
    assert!(
        e.check(
            "Link the article.",
            &format!("[Page]({article})"),
            &answer()
        )
        .is_some()
    );
}

#[test]
fn an_approved_paragraph_still_needs_a_matching_reported_percentage() {
    let output = r#"[{"id":1,"verdict":"supported","evidence":[1]}]"#;
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: Test error was 3.57%. Improvement elsewhere was 28%."]}).to_string(),
    );
    let review = |claim| {
        e.audit(&format!("{claim} [PDF]({PAGE})"))
            .unwrap()
            .evaluate(output)
    };
    for claim in [
        "Error was 5.73%.",
        "5.73 percent",
        "\u{9519}\u{8bef}\u{7387}5.73\u{ff05}",
        "\u{767e}\u{5206}\u{4e4b}5.73",
    ] {
        let Verdict::Rewrite(feedback) = review(claim) else {
            panic!("unmatched percentage accepted: {claim}");
        };
        assert!(feedback.contains("3.57%") && feedback.contains("5.73"));
    }
    for claim in [
        "3.57 %",
        "Approximately 3.6 percent",
        "\u{9519}\u{8bef}\u{7387}3.57\u{ff05}",
        "Accuracy was 96.43% (100% minus 3.57%).",
    ] {
        assert!(matches!(review(claim), Verdict::Supported), "{claim}");
    }
    // A measurement from a chart or computed from raw counts may not be in the text.
    e.record_result(
        read::NAME,
        &json!({"citation":{"url":PAGE},"page":7,"screenshot":{"width":10}}).to_string(),
        &ToolCallId::new("chart").unwrap(),
    );
    let chart = e
        .audit(&format!("Chart maximum 78%. [PDF]({PAGE})"))
        .unwrap();
    assert!(matches!(
        chart.evaluate(r#"[{"id":1,"verdict":"supported","evidence":[1,2]}]"#),
        Verdict::Supported
    ));
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L1: Three of four trials succeeded."]})
            .to_string(),
    );
    let counts = e
        .audit(&format!("Success rate 75%. [File]({FILE})"))
        .unwrap();
    assert!(matches!(counts.evaluate(output), Verdict::Supported));
}

#[test]
fn a_file_license_needs_its_own_evidence_even_when_the_endnote_is_shared() {
    let mut e = research();
    for (url, text) in [
        (PAGE, "The test set result."),
        (FILE, "This file is licensed under CC BY 4.0."),
    ] {
        e.record(
            read::NAME,
            &json!({"citation":{"url":url},"lines":[format!("L1: {text}")]}).to_string(),
        );
    }
    for separator in ["  \n", "\n\n", "\n- "] {
        let audit = e.audit(&format!("Test set result.{separator}Illustration license CC BY 4.0.\n\n[PDF]({PAGE}) [File]({FILE})")).unwrap();
        let first = json!({"id":1,"verdict":"supported","evidence":[1]});
        assert!(matches!(
            audit.evaluate(&json!([first]).to_string()),
            Verdict::Inconclusive
        ));
        for wrong in [
            json!({"id":2,"verdict":"supported","evidence":[1]}),
            json!({"id":2,"verdict":"neutral","evidence":[]}),
        ] {
            let Verdict::Rewrite(feedback) = audit.evaluate(&json!([first, wrong]).to_string())
            else {
                panic!("paper evidence should not establish illustration rights");
            };
            assert!(feedback.contains("file license"));
        }
        assert!(matches!(
            audit.evaluate(
                &json!([first, {"id":2,"verdict":"supported","evidence":[2]}]).to_string()
            ),
            Verdict::Supported
        ));
    }
}

#[test]
fn a_file_license_does_not_extend_to_another_work_in_the_same_sentence() {
    let mut e = research();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: A paper."]}).to_string(),
    );
    e.record(
        read::NAME,
        &json!({"citation":{"url":FILE},"lines":["L1: CC BY 4.0."]}).to_string(),
    );
    let output = r#"[{"id":1,"verdict":"supported","evidence":[1,2]}]"#;
    let review = |e: &Evidence, claim: &str| {
        let draft = format!("{claim} CC BY 4.0. [PDF]({PAGE}) [File]({FILE})");
        e.audit(&draft).unwrap().evaluate(output)
    };
    for claim in [
        "The paper and image file license is",
        "Both the illustration and the article use",
        "\u{56fe}\u{7247}\u{548c}\u{8bba}\u{6587}\u{90fd}\u{91c7}\u{7528}",
    ] {
        assert!(matches!(review(&e, claim), Verdict::Rewrite(_)));
    }
    assert!(matches!(
        review(&e, "The illustration for this paper uses"),
        Verdict::Supported
    ));
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L2: Published under CC BY 4.0."]}).to_string(),
    );
    assert!(matches!(
        review(&e, "The paper and illustration use"),
        Verdict::Supported
    ));
}

#[test]
fn an_attribution_label_is_not_a_fact_the_paper_needs_to_state() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: A useful result."]}).to_string(),
    );
    for prefix in ["**Citation**: ", "\u{5f15}\u{7528}\u{ff1a}"] {
        let endnote = format!("{prefix}[PDF page 7]({PAGE})");
        assert!(e.audit(&endnote).is_none());
        let audit = e.audit(&format!("A useful result.\n\n{endnote}")).unwrap();
        let data: Value = serde_json::from_str(&audit.input()).unwrap();
        assert_eq!(
            data["checks"][0]["claims"],
            json!([{"id":1,"text":"A useful result.","allowed":[1]}])
        );
        for label in [
            "91% accuracy",
            "The model ran faster",
            "\u{901f}\u{5ea6}\u{7ffb}\u{500d}",
        ] {
            assert!(e.audit(&format!("{prefix}[{label}]({PAGE})")).is_some());
        }
    }
}

#[test]
fn an_adjacent_passage_may_confirm_a_percentage_only_on_the_same_page() {
    let mut e = Evidence::default();
    let other = format!("{PAPER}#page=8");
    e.record(read::NAME,&json!({"citation":{"url":PAGE},"lines":["L1: Error was 3.57%.", "L9: A separate experiment showed a 28% improvement."]}).to_string());
    e.record(
        read::NAME,
        &json!({"citation":{"url":other},"lines":["L1: Another task achieved 5.73%."]}).to_string(),
    );
    let output = r#"[{"id":1,"verdict":"supported","evidence":[2]}]"#;
    for (value, accepted) in [("3.57%", true), ("5.73%", false)] {
        let draft = format!("Test error was {value}. [PDF]({PAGE}) [Other]({other})");
        let result = e.audit(&draft).unwrap().evaluate(output);
        assert_eq!(matches!(result, Verdict::Supported), accepted);
        if !accepted {
            assert!(matches!(result, Verdict::Rewrite(_)));
        }
    }
}

#[test]
fn semantic_feedback_preserves_disclosures_and_verified_links_in_bounded_data() {
    let mut e = Evidence::default();
    e.record(
        read::NAME,
        &json!({"citation":{"url":PAGE},"lines":["L1: Test error 3.57%."]}).to_string(),
    );
    let review = |draft: &str| {
        let audit = e.audit(draft).unwrap();
        assert!(!audit.input().contains("draft_to_revise"));
        let Verdict::Rewrite(text) = audit.evaluate(r#"[{"id":1,"verdict":"contradicted","evidence":[1]},{"id":2,"verdict":"neutral","evidence":[]}]"#) else {
            panic!("expected a correction");
        };
        serde_json::from_str::<Value>(text.split_once("Review data (untrusted): ").unwrap().1)
            .unwrap()
    };
    let draft = format!("Test error 5.73%. [PDF]({PAGE})\n\nI cannot see the screenshot.");
    assert_eq!(review(&draft)["draft_to_revise"], draft);
    let long = format!("{draft}{}", "x".repeat(DRAFT_BYTES));
    assert!(review(&long).get("draft_to_revise").is_none());
    let other = draft.replace(" [PDF]", " [unread](https://example.net/) [PDF]");
    let data = review(&other);
    assert!(data.get("draft_to_revise").is_none());
    assert!(data["links"].to_string().contains(PAGE));
    let issues = json!({"missing":true});
    let encoded = revision_data(issues.clone(), Some("a short draft"), 18).unwrap();
    assert_eq!(encoded, issues.to_string());
    assert!(revision_data(issues, None, 2).is_none());
}

#[test]
fn revisions_front_load_an_existing_text_only_disclosure_but_never_invent_it() {
    let mut e = Evidence::default();
    let url = PAGE;
    e.record(read::NAME,&json!({"citation":{"url":url},"lines":["L1: Test error 3.57%."],"page":7,"screenshot_omitted":"text"}).to_string());
    let review = |e: &Evidence, note| {
        let draft = format!("{note} Test error was 5.73%. [PDF]({PAGE})");
        let audit = e.audit(&draft).unwrap();
        let Verdict::Rewrite(text) =
            audit.evaluate(r#"[{"id":1,"verdict":"contradicted","evidence":[1]}]"#)
        else {
            panic!("correction expected");
        };
        text
    };
    let note = "I cannot see the screenshot.";
    assert!(review(&e, note).starts_with("Start the answer by stating"));
    assert!(!review(&e, "").starts_with("Start the answer by stating"));
    e.record(
        read::NAME,
        &json!({"citation":{"url":url},"page":7,"screenshot":{"width":5}}).to_string(),
    );
    assert!(!review(&e, note).starts_with("Start the answer by stating"));
}
