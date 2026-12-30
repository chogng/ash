use super::*;

#[test]
fn searches_bind_the_destination_and_reject_invalid_fields() {
    for name in [LITERATURE, IMAGES] {
        for value in [
            json!({"query":" "}),
            json!({"query":"a\nb"}),
            json!({"query":"x".repeat(257)}),
            json!({"query":"test","limit":11}),
            json!({"query":"test","limit":0}),
            json!({"query":"test","offset":9991}),
            json!({"query":"test","offset":-1}),
            json!({"query":"test","url":"https://example.org"}),
        ] {
            assert!(Search::parse(name, &value).is_err(), "{value}");
        }
        let search = Search::parse(name, &json!({"query":"A&B?x=1"})).unwrap();
        assert!(!search.url.query_pairs().any(|(name, _)| name == "B?x"));
    }
    assert!(Search::parse("unknown", &json!({"query":"test"})).is_err());
    assert!(Search::parse(IMAGES, &json!({"query":"test","previews":4})).is_err());
    assert!(Search::parse(IMAGES, &json!({"query":"test","source":"arxiv"})).is_err());
    assert!(Search::parse(LITERATURE, &json!({"query":"test","previews":0})).is_err());
    assert!(Search::parse(LITERATURE, &json!({"query":"test","source":"other"})).is_err());
}

#[test]
fn arxiv_keeps_versioned_urls_namespaces_and_pagination() {
    let search = Search::parse(
        LITERATURE,
        &json!({"query":"A & B","mode":"title","limit":1,"offset":2}),
    )
    .unwrap();
    assert_eq!(search.url.host_str(), Some("export.arxiv.org"));
    assert_eq!(search.url.query_pairs().next().unwrap().1, "ti:\"A & B\"");
    let feed = r#"<feed xmlns="http://www.w3.org/2005/Atom" xmlns:os="http://a9.com/-/spec/opensearch/1.1/" xmlns:a="http://arxiv.org/schemas/atom">
    <os:totalResults>4</os:totalResults>
    <entry><title>A &amp; B</title><id>http://arxiv.org/abs/cs/0102030v2</id>
      <author><name>Jane Doe</name></author><published>2001-02-01</published>
      <a:doi>10.1234/test</a:doi><summary>One
      two</summary>
    </entry></feed>"#;
    let data = search.decode(feed.as_bytes()).unwrap();
    let paper = &data["results"][0];
    assert_eq!(data["next_offset"], 3);
    assert_eq!(paper["title"], "A & B");
    assert_eq!(paper["url"], "https://arxiv.org/abs/cs/0102030v2");
    assert_eq!(paper["pdf_url"], "https://arxiv.org/pdf/cs/0102030v2");
    assert_eq!(paper["year"], 2001);
    assert_eq!(paper["doi"], "10.1234/test");
    assert_eq!(paper["authors"], json!(["Jane Doe"]));
    assert_eq!(paper["abstract_snippet"], "One two");
    assert!(
        search
            .decode(
                feed.replace("arxiv.org/abs", "other.example/abs")
                    .as_bytes()
            )
            .is_err()
    );
    assert!(search.decode(b"<html>login</html>").is_err());
    let words = Search::parse(LITERATURE, &json!({"query":"deep learning"})).unwrap();
    assert_eq!(
        words.url.query_pairs().next().unwrap().1,
        "all:\"deep\" AND all:\"learning\""
    );
}

#[test]
fn crossref_preserves_missing_metadata_and_filters_bad_links() {
    let search = Search::parse(LITERATURE, &json!({"query":"sample","source":"crossref"})).unwrap();
    assert_eq!(search.url.host_str(), Some("api.crossref.org"));
    let authors = vec![json!({"given":"Jane","family":"Doe"}); 14];
    let body = json!({"status":"ok","message":{"total-results":2,"items":[
        {"title":["An <i>example</i>"],"DOI":"10.1234/alpha#test","author":authors,
         "abstract":"<jats:p>Findings &amp; <i>details</i></jats:p>","published":{"date-parts":[[2021]]},
         "link":[{"content-type":"application/pdf","URL":"https://user:secret@example.org/bad"},
                 {"content-type":"application/pdf","URL":"https://example.org/paper.pdf"}]},
        {"DOI":"10.1234/other","link":[{"content-type":"text/html","URL":"https://example.org"}]}
    ]}});
    let data = search.decode(body.to_string().as_bytes()).unwrap();
    let paper = &data["results"][0];
    assert_eq!(paper["url"], "https://doi.org/10.1234/alpha%23test");
    assert_eq!(paper["title"], "An example");
    assert_eq!(paper["pdf_url"], "https://example.org/paper.pdf");
    assert_eq!(paper["authors"][0], "Jane Doe");
    assert_eq!(paper["authors_truncated"], true);
    assert_eq!(paper["abstract_snippet"], "Findings & details");
    assert_eq!(paper["year"], 2021);
    assert!(data["next_offset"].is_null());
    assert!(data["results"][1]["year"].is_null());
    assert!(data["results"][1]["pdf_url"].is_null());
    assert!(search.decode(b"{}").is_err());
}

#[test]
fn commons_sorts_by_relevance_and_confines_preview_hosts() {
    let search = Search::parse(IMAGES, &json!({"query":"diagram","previews":2})).unwrap();
    let page = |rank, host: &str| {
        json!({
            "title":format!("File:Chart {rank}.png"),"index":rank,
            "imageinfo":[{
                "mime":"image/png","width":640,"height":480,
                "descriptionurl":format!("https://commons.wikimedia.org/wiki/File:Chart_{rank}.png"),
                "url":"https://upload.wikimedia.org/wikipedia/commons/a/a1/X.png?utm_source=commons",
                "thumburl":format!("https://{host}/wikipedia/commons/thumb/a/a1/X.png/500px-X.png"),
                "extmetadata":{"Artist":{"value":"<span style='display:none'>ID</span><a href='/user'>Author</a>"},"LicenseShortName":{"value":"CC0"}}
            }]
        })
    };
    let body = json!({"continue":{"gsroffset":2},"query":{"pages":[
        page(2,"thumb.wikimedia.org.example.org"),page(1,"thumb.wikimedia.org"),
    ]}});
    let data = search.decode(body.to_string().as_bytes()).unwrap();
    let first = &data["results"][0];
    assert_eq!(first["title"], "Chart 1.png");
    assert_eq!(first["artist"], "Author");
    assert_eq!(first["license"], "CC0");
    assert_eq!(
        first["image_url"],
        "https://upload.wikimedia.org/wikipedia/commons/a/a1/X.png"
    );
    assert!(first["thumbnail_url"].as_str().unwrap().contains("500px"));
    assert!(data["results"][1]["thumbnail_url"].is_null());
    assert_eq!(data["next_offset"], 2);
    let busy = br#"{"error":{"code":"cirrussearch-too-busy-error"}}"#;
    assert!(matches!(search.decode(busy), Err(SearchError::Busy)));
    let limited = br#"{"error":{"code":"ratelimited"}}"#;
    assert!(matches!(
        search.decode(limited),
        Err(SearchError::Failed(_))
    ));
    let none = search.decode(br#"{"batchcomplete":true}"#).unwrap();
    assert_eq!(none["results"], json!([]));
}

#[test]
fn wikipedia_uses_free_lead_images_and_distinct_file_pages() {
    let search = Search::parse(
        IMAGES,
        &json!({"source":"wikipedia","query":"machine learning","previews":0}),
    )
    .unwrap();
    assert_eq!(search.url.domain(), Some("en.wikipedia.org"));
    assert!(
        search
            .url
            .query_pairs()
            .any(|(k, v)| k == "pilicense" && v == "free")
    );
    let body = json!({"query":{"pages":[
        {"index":1,"title":"No lead image"},
        {"index":2,"title":"Sample","fullurl":"https://en.wikipedia.org/wiki/Example",
         "pageimage":"Example_#1.jpg",
         "original":{"source":"https://upload.wikimedia.org/wikipedia/commons/a/a1/Example_%231.jpg","height":480,"width":640},
         "thumbnail":{"source":"https://other.example/wikipedia/commons/thumb/x.jpg"}}
    ]}});
    let result = search.decode(body.to_string().as_bytes()).unwrap();
    let first = &result["results"][0];
    assert_eq!(
        first["url"],
        "https://commons.wikimedia.org/wiki/File:Example_%231.jpg"
    );
    assert_eq!(
        first["article_url"],
        "https://en.wikipedia.org/wiki/Example"
    );
    assert!(first["thumbnail_url"].is_null());
    assert!(first["license"].is_null());
}

#[test]
fn default_multiword_queries_broaden_only_after_a_real_title_miss() {
    let args = json!({"query":"Attention Is All You Need"});
    let search = Search::parse(LITERATURE, &args).unwrap();
    assert_eq!(
        search.url.query_pairs().next().unwrap().1,
        r#"ti:"Attention Is All You Need""#
    );
    let empty = search
        .decode(b"<feed><totalResults>0</totalResults></feed>")
        .unwrap();
    assert_eq!(empty["mode"], "title");
    let broad = search.keyword_fallback(&empty).unwrap();
    assert_eq!(broad.url.origin(), search.url.origin());
    assert!(broad.url.query_pairs().next().unwrap().1.contains(" AND "));
    assert!(broad.keyword_fallback(&empty).is_none());
    let exhausted = search
        .decode(b"<feed><totalResults>5</totalResults></feed>")
        .unwrap();
    assert!(search.keyword_fallback(&exhausted).is_none());
    for mode in ["title", "keywords"] {
        let fixed = Search::parse(
            LITERATURE,
            &json!({"query":"Attention Is All You Need","mode":mode}),
        )
        .unwrap();
        assert!(fixed.keyword_fallback(&empty).is_none());
    }
}

#[test]
fn wikipedia_file_limit_skips_imageless_articles_and_resumes_at_the_next_file() {
    let search = Search::parse(
        IMAGES,
        &json!({"source":"wikipedia","query":"models","limit":1,"offset":20}),
    )
    .unwrap();
    for name in ["gsrlimit", "pilimit"] {
        assert!(search.url.query_pairs().any(|(key, value)| {
            key == name
                && value
                    .parse::<u32>()
                    .is_ok_and(|v| v > 1 && v <= MAX_RESULTS)
        }));
    }
    let photo = |index, name: &str| {
        json!({
            "index":index,"title":name,
            "fullurl":format!("https://en.wikipedia.org/wiki/{name}"),
            "pageimage":format!("{name}.jpg"),
            "original":{"source":format!("https://upload.wikimedia.org/wikipedia/commons/a/a1/{name}.jpg")}
        })
    };
    let body = json!({
        "continue":{"gsroffset":30},
        "query":{"pages":[
            photo(24,"Second"), {"index":21}, photo(22,"First"), {"index":23}
        ]}
    });
    let result = search.decode(body.to_string().as_bytes()).unwrap();
    assert_eq!(result["results"].as_array().unwrap().len(), 1);
    assert_eq!(result["results"][0]["title"], "First");
    assert_eq!(result["next_offset"], 23);
    assert_eq!(search.previews, 1);
}
