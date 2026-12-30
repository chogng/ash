use super::*;
use ash_http_client::HttpHeader;
use ash_http_client::HttpResponse;

const PAGE: &str = "https://docs.example.org/manual/guide";

fn snapshot(kind: &str, body: impl Into<Vec<u8>>) -> Result<Snapshot, String> {
    Snapshot::extract(
        Url::parse(PAGE).unwrap(),
        &HttpResponse::new(
            200,
            vec![HttpHeader::new("Content-Type", kind)],
            body.into(),
        ),
    )
}

fn excerpt(page: &Snapshot, args: Value) -> Value {
    let read = Read::parse(&args).unwrap();
    let fragment = match &read.target {
        Target::Url(url) => url.fragment(),
        Target::Reference { .. } => None,
    };
    serde_json::from_str(&page.excerpt("page_test", &read, fragment).unwrap()).unwrap()
}

#[test]
fn hidden_license_metadata_cannot_supply_a_citation_or_a_link() {
    let page = snapshot(
        "text/html",
        r#"<main><table style="display:none"><tr><td>Hidden <a href="/unused">license</a></td></tr></table>
            <p style="color: red; DISPLAY: None !important; display: block">Hidden</p>
            <p style="display:none; display: block">Visible <a href="/license">license</a></p>
            <p style="--display:none">Public credit</p></main>"#,
    )
    .unwrap();
    let result = excerpt(&page, json!({"url":PAGE,"find":"license"}));
    assert_eq!(result["lines"][0], "L1: Visible [license](link:1)");
    assert!(result["lines"].to_string().contains("Public credit"));
    assert!(!result["lines"].to_string().contains("Hidden"));
    assert_eq!(page.link(1).unwrap().path(), "/license");
    assert!(page.link(2).is_none());
}

#[test]
fn extracts_the_article_and_binds_only_navigable_links() {
    let page = snapshot(
        "text/html; charset=UTF-8",
        r#"
        <title>Guide &amp; Examples</title><base href="/v2/">
        <nav>Navigation</nav><div>Banner</div>
        <main><h1>Release</h1><p>Read <a href="start?a=1&amp;b=2#intro">Getting started</a>.</p>
        <a href="javascript:void(0)">bad</a><a href="https://a:b@example.com">private</a>
        <a href="../api">API</a>
        <pre><code>let a = 42;</code></pre>
        <script>secret</script><div hidden>secret</div><footer>secret</footer></main>"#,
    )
    .unwrap();
    let output = excerpt(&page, json!({"url": PAGE}));
    assert_eq!(output["citation"]["url"], PAGE);
    assert_eq!(output["citation"]["title"], "Guide & Examples");
    let text = output["lines"].to_string();
    for expected in [
        "# Release",
        "[Getting started](link:1)",
        "[API](link:2)",
        "let a = 42;",
    ] {
        assert!(text.contains(expected), "{text}");
    }
    for hidden in ["secret", "Navigation", "Banner", "javascript:", "a:b@"] {
        assert!(!text.contains(hidden), "{text}");
    }
    assert_eq!(
        page.link(1).unwrap().as_str(),
        "https://docs.example.org/v2/start?a=1&b=2#intro"
    );
    assert_eq!(
        page.link(2).unwrap().as_str(),
        "https://docs.example.org/api"
    );
    assert_eq!(page.link(0), None);
    assert_eq!(page.link(3), None);
}

#[test]
fn paging_and_literal_search_share_stable_one_based_coordinates() {
    let page = snapshot("text/markdown", "First\nA.B\nThird\n\naxb\na.b\nLast").unwrap();
    let output = excerpt(&page, json!({"url":PAGE, "max_lines":2}));
    assert_eq!(output["lines"], json!(["L1: First", "L2: A.B"]));
    assert_eq!(output["total_lines"], 7);
    assert_eq!(output["next_start_line"], 3);
    let second = excerpt(&page, json!({"ref_id":"page_test", "start_line":3}));
    assert_eq!(second["lines"][0], "L3: Third");
    assert!(second["next_start_line"].is_null());
    let first = excerpt(
        &page,
        json!({"ref_id":"page_test", "find":"a.b", "max_lines":1}),
    );
    assert_eq!(first["match_line"], 2);
    assert_eq!(first["lines"], json!(["L2: A.B"]));
    let more = excerpt(
        &page,
        json!({"ref_id":"page_test", "find":"A.B", "start_line":first["next_start_line"]}),
    );
    assert_eq!(more["match_line"], 6);
    assert_eq!(more["citation"]["start_line"], 4);
    assert_eq!(more["citation"]["end_line"], 7);
    let missing = excerpt(&page, json!({"url":PAGE,"find":"absent"}));
    assert_eq!(missing["lines"], json!([]));
    assert!(missing["next_start_line"].is_null());
    assert!(missing["citation"].is_null());
    assert!(missing["note"].as_str().unwrap().contains("ref_id"));
    assert!(
        page.excerpt(
            "page_test",
            &Read::parse(&json!({"url":PAGE,"start_line":8})).unwrap(),
            None
        )
        .is_err()
    );
}

#[test]
fn long_unicode_text_can_be_read_without_clipping() {
    let text = "🦀".repeat(6000);
    let page = snapshot("text/plain", text.as_bytes()).unwrap();
    let first = excerpt(&page, json!({"url":PAGE}));
    assert!(first["next_start_line"].is_number());
    let second = excerpt(
        &page,
        json!({"ref_id":"page_test", "start_line":first["next_start_line"]}),
    );
    let restored: String = [first, second]
        .iter()
        .flat_map(|o| o["lines"].as_array().unwrap())
        .map(|line| line.as_str().unwrap().split_once(": ").unwrap().1)
        .collect();
    assert_eq!(restored, text);
}

#[test]
fn handles_charset_and_rejects_binary_empty_or_oversized_pages() {
    let page = snapshot("text/plain; charset=windows-1252", b"caf\xe9".to_vec()).unwrap();
    assert_eq!(excerpt(&page, json!({"url":PAGE}))["lines"][0], "L1: café");
    assert!(snapshot("application/pdf", "%PDF").is_err());
    assert!(snapshot("text/html", "<script>boot()</script>").is_err());
    assert!(snapshot("text/plain", "a\0b").is_err());
    assert!(snapshot("text/plain", "x".repeat(MAX_PAGE_BYTES + 1)).is_err());
}

#[test]
fn rejects_ambiguous_or_out_of_range_requests() {
    for args in [
        json!({}),
        json!({"url":PAGE, "ref_id":"x"}),
        json!({"url":PAGE,"link_id":1}),
        json!({"url":"file:///etc/passwd"}),
        json!({"url":"https://user:pw@example.org/"}),
        json!({"ref_id":"x","link_id":0}),
        json!({"ref_id":"x","find":" "}),
        json!({"url":PAGE,"max_lines":0}),
        json!({"url":PAGE,"max_lines":201}),
        json!({"url":PAGE,"start_line":0}),
        json!({"url":PAGE,"headers":{}}),
    ] {
        assert!(Read::parse(&args).is_err(), "{args}");
    }
}

#[test]
fn fragments_locate_headings_and_definitions_without_changing_snapshot_lines() {
    let page = snapshot(
        "text/html",
        r##"<main><p>&#xF0000; first</p>
        <a href="#example">Example</a>
        <section id="example"><h2><a href="#example">Example</a></h2><p>Body</p></section>
        <dl><dt id="collections.deque"><strong>deque</strong></dt><dd>Both ends</dd></dl>
        <h2 id="café">Unicode</h2></main>"##,
    )
    .unwrap();
    let initial = excerpt(&page, json!({"url":PAGE}));
    assert_eq!(initial["lines"][0], "L1: \u{f0000} first");
    for (fragment, target) in [
        ("example", "## [Example](link:2)"),
        ("collections.deque", "deque"),
        ("caf%C3%A9", "Unicode"),
    ] {
        let url = format!("{PAGE}#{fragment}");
        let selected = excerpt(&page, json!({"url":url, "max_lines":1}));
        let line = selected["citation"]["start_line"].as_u64().unwrap() as usize;
        assert!(line > 1);
        assert_eq!(selected["citation"]["url"], url);
        assert_eq!(selected["lines"][0], initial["lines"][line - 1]);
        assert!(
            selected["lines"][0].as_str().unwrap().contains(target),
            "{selected}"
        );
    }
    let start = excerpt(
        &page,
        json!({"url":format!("{PAGE}#example"),"start_line":1}),
    );
    assert_eq!(start, initial);
    assert_eq!(
        excerpt(&page, json!({"url":format!("{PAGE}#missing")})),
        initial
    );
}

#[test]
fn find_matches_visible_words_across_markdown_formatting() {
    let page=snapshot("text/html",r#"<p><em>class</em> collections.deque</p><p>Use <a href="/details"><code>this method</code></a> now.</p>"#).unwrap();
    let hit = excerpt(&page, json!({"url":PAGE,"find":"class collections.deque"}));
    assert_eq!(hit["match_line"], 1);
    assert_eq!(hit["lines"][0], "L1: *class* collections.deque");
    assert_eq!(
        excerpt(&page, json!({"url":PAGE,"find":"use this method now"}))["match_line"],
        3
    );
    let plain = snapshot("text/plain", "*class* collections.deque").unwrap();
    assert!(
        excerpt(&plain, json!({"url":PAGE,"find":"class collections.deque"}))["match_line"]
            .is_null()
    );
}

#[test]
fn pdf_coordinates_and_search_are_page_relative() {
    let args = json!({"url":format!("{PAGE}#page=4"),"find":"architectures","start_line":12,"screenshot":true});
    let read = Read::parse(&args).unwrap();
    assert_eq!(read.pdf_start(Some("zoom=90&page=4")).unwrap(), 4);
    assert!(read.pdf_start(Some("page=0")).is_err());
    let page = Snapshot::pdf_page(
        Url::parse(PAGE).unwrap(),
        "Paper",
        5,
        "Example\r\narchitec\u{2}tures [2]\r\nx²\u{ad}".into(),
    )
    .unwrap();
    let matched = page.pdf_excerpt("paper", &read, false).unwrap();
    assert_eq!(matched["match_line"], 2);
    assert_eq!(matched["citation"]["url"], format!("{PAGE}#page=5"));
    assert_eq!(
        matched["lines"],
        json!(["L1: Example", "L2: architectures [2]", "L3: x²"])
    );
    assert!(page.pdf_excerpt("paper", &read, true).is_err());
    let explicit = Read::parse(&json!({"url": PAGE, "page": 2})).unwrap();
    assert_eq!(explicit.pdf_start(Some("page=4")).unwrap(), 2);
    let blank = Snapshot::pdf_page(Url::parse(PAGE).unwrap(), "Scan", 2, "\n\r\t".into()).unwrap();
    let excerpt = blank.pdf_excerpt("scan", &explicit, true).unwrap();
    assert_eq!(excerpt["total_lines"], 0);
    assert!(excerpt["citation"]["start_line"].is_null());
    let html = snapshot("text/html", "<p>Document login</p>").unwrap();
    assert!(html.excerpt("login", &explicit, None).is_err());
    for args in [
        json!({"url":PAGE,"page":0}),
        json!({"url":PAGE,"page":-1}),
        json!({"url":PAGE,"page":4294967296u64}),
        json!({"url":PAGE,"screenshot":"true"}),
    ] {
        assert!(Read::parse(&args).is_err(), "{args}");
    }
}

#[test]
fn pdf_search_uses_physical_lines_for_wrapped_phrases_and_citations() {
    let page = Snapshot::pdf_page(
        Url::parse(PAGE).unwrap(),
        "Paper",
        3,
        "\nFig. 1\nÉtude: fully  \r\n  connected layers for both\nencoders and self-\nattention\n\nTable 2".into(),
    )
    .unwrap();
    let find = |pattern: &str, start: usize, limit: usize| {
        let args = json!({"url": PAGE, "find":pattern, "start_line":start, "max_lines":limit});
        page.pdf_excerpt("paper", &Read::parse(&args).unwrap(), true)
            .unwrap()
    };
    let hit = find("FULLY connected layers for both encoders", 1, 3);
    assert_eq!(hit["match_line"], 3);
    assert_eq!(hit["match_end_line"], 5);
    assert_eq!(hit["citation"]["start_line"], 3);
    assert_eq!(hit["citation"]["end_line"], 5);
    assert_eq!(hit["lines"][1], "L4:   connected layers for both");
    assert_eq!(find("self-attention", 4, 2)["match_line"], 5);
    assert!(find("fully connected", 4, 4)["citation"].is_null());
    assert!(find("attention Table", 1, 4)["citation"].is_null());
    let limited = find("fully connected", 1, 1);
    assert_eq!(limited["match_end_line"], 4);
    assert_eq!(limited["next_start_line"], 4);
    assert_eq!(limited["citation"]["end_line"], 3);
}

#[test]
fn upgrades_only_same_site_default_port_links_from_secure_pages() {
    let page = snapshot(
        "text/html",
        r#"
        <a href="http://docs.example.org/paper.pdf#page=3">PDF</a>
        <a href="http://other.example.org/paper.pdf">external</a>
        <a href="http://docs.example.org:8080/article">custom</a>"#,
    )
    .unwrap();
    assert_eq!(
        page.link(1).unwrap().as_str(),
        "https://docs.example.org/paper.pdf#page=3"
    );
    assert_eq!(page.link(2).unwrap().scheme(), "http");
    assert_eq!(page.link(3).unwrap().scheme(), "http");
}

#[test]
fn image_only_links_keep_labels_without_deferred_image_urls() {
    let page=snapshot("text/html",r#"<p><a href="/paper.pdf"><img alt="Download PDF" src="/empty" srcset="https://tracker.example/2x 2x"></a>
        <img alt="Author" data-src="https://tracker.example/author"></p>"#).unwrap();
    let result = excerpt(&page, json!({"url":PAGE}));
    let lines = result["lines"].to_string();
    assert!(lines.contains("[Download PDF](link:1)"), "{lines}");
    assert!(lines.contains("Author"));
    assert!(!lines.contains("tracker.example"));
}

#[test]
fn screenshot_on_html_keeps_the_text_but_explicit_pdf_pages_are_not_reinterpreted() {
    let page = snapshot("text/html", "<main><p>Attribution details</p></main>").unwrap();
    let result = excerpt(&page, json!({"url":PAGE, "screenshot":true}));
    assert!(result["screenshot_omitted"].is_string());
    assert_eq!(result["lines"][0], "L1: Attribution details");
    assert_eq!(result["citation"]["url"], PAGE);
    let wrong = Read::parse(&json!({"url":PAGE,"page":2})).unwrap();
    assert!(page.excerpt("page_test", &wrong, None).is_err());
}

#[test]
fn pdf_figure_search_keeps_following_context_within_the_requested_budget() {
    let page = Snapshot::pdf_page(
        Url::parse(PAGE).unwrap(),
        "Test",
        4,
        "Figure 2: Overview\nFirst paragraph\nMore text\nExplanation\nFinal line".into(),
    )
    .unwrap();
    let query = Read::parse(&json!({"url":PAGE,"find":"Figure 2:","max_lines":4})).unwrap();
    let result = page.pdf_excerpt("p", &query, true).unwrap();
    assert_eq!(result["lines"][3], "L4: Explanation");
    assert_eq!(result["citation"]["end_line"], 4);
    assert_eq!(result["lines"].as_array().unwrap().len(), 4);
}
