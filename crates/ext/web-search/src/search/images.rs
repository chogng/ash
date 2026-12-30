use serde_json::Value;
use serde_json::json;
use url::Url;

use super::ImageSource;
use super::Search;
use super::SearchError;
use super::markup;
use super::plain;
use crate::read::page_url;

const ERROR: &str = "Invalid Wikimedia response. Try a different search.";

pub(super) fn url(source: ImageSource, query: &str, limit: u32, offset: u32) -> Url {
    // Wikipedia ranks articles, many of which have no eligible lead image.
    // Filter a bounded candidate page before applying the requested file limit.
    let limit = match source {
        ImageSource::Wikipedia => super::MAX_RESULTS,
        ImageSource::Commons => limit,
    };
    let endpoint = match source {
        ImageSource::Commons => "https://commons.wikimedia.org/w/api.php",
        ImageSource::Wikipedia => "https://en.wikipedia.org/w/api.php",
    };
    let mut url = Url::parse(endpoint).unwrap();
    let mut pairs = url.query_pairs_mut();
    pairs
        .append_pair("format", "json")
        .append_pair("formatversion", "2")
        .append_pair("action", "query")
        .append_pair("generator", "search")
        .append_pair("gsrlimit", &limit.to_string())
        .append_pair("gsroffset", &offset.to_string());
    match source {
        ImageSource::Commons => pairs
            .append_pair("gsrnamespace", "6")
            .append_pair("gsrsearch", &format!("{query} filetype:bitmap|drawing"))
            .append_pair("prop", "imageinfo")
            .append_pair("iiprop", "url|size|mime|extmetadata")
            .append_pair("iiextmetadatafilter", "LicenseShortName|LicenseUrl|Artist")
            .append_pair("iiurlwidth", "500"),
        ImageSource::Wikipedia => pairs
            .append_pair("gsrsearch", query)
            .append_pair("prop", "pageimages|info")
            .append_pair("inprop", "url")
            .append_pair("piprop", "thumbnail|original|name")
            .append_pair("pithumbsize", "500")
            .append_pair("pilicense", "free")
            .append_pair("pilimit", &limit.to_string()),
    };
    drop(pairs);
    url
}

fn media(value: &Value, hosts: &[&str], prefix: &str) -> Option<String> {
    let mut url = page_url(Url::parse(value.as_str()?).ok()).ok()?;
    if url.scheme() != "https"
        || !hosts.contains(&url.domain()?)
        || url.port().is_some()
        || !url.path().starts_with(prefix)
    {
        return None;
    }
    if url.query_pairs().all(|(name, _)| name.starts_with("utm_")) {
        url.set_query(None);
    }
    Some(url.into())
}

fn image(page: &Value) -> Option<Value> {
    let info = &page["imageinfo"][0];
    let meta = &info["extmetadata"];
    let mime = info["mime"].as_str()?.strip_prefix("image/")?;
    let url = media(
        &info["descriptionurl"],
        &["commons.wikimedia.org"],
        "/wiki/File:",
    )?;
    let original = media(
        &info["url"],
        &["upload.wikimedia.org"],
        "/wikipedia/commons/",
    )?;
    let thumbnail = media(
        &info["thumburl"],
        &["thumb.wikimedia.org", "upload.wikimedia.org"],
        "/wikipedia/commons/",
    );
    let license_url = meta["LicenseUrl"]["value"]
        .as_str()
        .and_then(|s| page_url(Url::parse(s).ok()).ok());
    let title = page["title"].as_str()?.strip_prefix("File:")?;
    Some(json!({
        "title":plain(title,300), "url":url, "image_url":original, "thumbnail_url":thumbnail,
        "mime_type":format!("image/{}",plain(mime,48)),
        "width":info["width"].as_u64(), "height":info["height"].as_u64(),
        "artist":meta["Artist"]["value"].as_str().map(|s|markup(s,200)),
        "license":meta["LicenseShortName"]["value"].as_str().map(|s|markup(s,80)),
        "license_url":license_url.as_ref().map(Url::as_str)
    }))
}

fn illustration(page: &Value) -> Option<Value> {
    let article = media(&page["fullurl"], &["en.wikipedia.org"], "/wiki/")?;
    let original = media(
        &page["original"]["source"],
        &["upload.wikimedia.org"],
        "/wikipedia/commons/",
    )?;
    let thumbnail = media(
        &page["thumbnail"]["source"],
        &["thumb.wikimedia.org", "upload.wikimedia.org"],
        "/wikipedia/commons/",
    );
    let file = page["pageimage"]
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 512)?;
    let mut url = Url::parse("https://commons.wikimedia.org/wiki/").unwrap();
    url.path_segments_mut()
        .ok()?
        .pop_if_empty()
        .push(&format!("File:{file}"));
    Some(json!({
        "title":plain(page["title"].as_str()?,300),"url":url.as_str(),"article_url":article,
        "image_url":original,"thumbnail_url":thumbnail,
        "width":page["original"]["width"].as_u64(),"height":page["original"]["height"].as_u64()
    }))
}

pub(super) fn decode(
    search: &Search,
    source: ImageSource,
    body: &[u8],
) -> Result<Value, SearchError> {
    let data: Value = serde_json::from_slice(body).map_err(|_| ERROR)?;
    if let Some(error) = data.get("error") {
        return Err(match error["code"].as_str() {
            Some("cirrussearch-too-busy-error") => return Err(SearchError::Busy),
            Some("ratelimited" | "maxlag") => {
                "Wikimedia has rate limited this request. Try again later."
            }
            _ => "Wikimedia rejected the query. Simplify the search terms.",
        }
        .into());
    }
    let mut next = data["continue"]["gsroffset"]
        .as_u64()
        .and_then(|n| u32::try_from(n).ok());
    let mut pages: Vec<_> = match data["query"]["pages"].as_array() {
        Some(pages) => pages.iter().collect(),
        None if data["batchcomplete"] == true && data.get("query").is_none() => Vec::new(),
        None => return Err(ERROR.into()),
    };
    // The generator returns page IDs in database order, with the relevance rank in index.
    pages.sort_by_key(|p| p["index"].as_u64().unwrap_or(u64::MAX));
    let mut results = Vec::new();
    for (position, page) in pages.iter().enumerate() {
        let row = match source {
            ImageSource::Commons => image(page),
            ImageSource::Wikipedia => illustration(page),
        };
        let Some(row) = row else { continue };
        if results.len() == search.limit as usize {
            // Resume at the first usable file we have not returned. The upstream
            // cursor would skip the rest of the candidate page.
            next = Some(search.offset + position as u32);
            break;
        }
        results.push(row);
    }
    if source == ImageSource::Commons && !pages.is_empty() && results.is_empty() {
        return Err("Wikimedia Commons returned no usable image files. Try another search.".into());
    }
    let source = match source {
        ImageSource::Commons => "commons",
        ImageSource::Wikipedia => "wikipedia",
    };
    Ok(search.results(source, results, None, next))
}
