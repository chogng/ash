use std::collections::HashSet;

use serde_json::Value;

use super::{color, digest, id, integer, nonnegative, only};

/// Trees, comment threads and library documents are deliberately absent.
pub fn mode(header: &Value) -> &'static str {
    let doc = &header["document"];
    let artifact = &header["artifact"];
    if !only(
        doc,
        &[
            "schemaVersion",
            "documentId",
            "title",
            "createdAt",
            "artifactOrder",
        ],
    ) || doc["schemaVersion"] != 2
        || !id(&doc["documentId"])
        || !doc["artifactOrder"]
            .as_array()
            .is_some_and(|ids| ids.len() == 1 && id(&ids[0]))
        || doc.get("createdAt").is_some_and(|v| !nonnegative(v))
    {
        return "document";
    }
    if !only(artifact, &["kind", "mode", "background", "coverFrameId"])
        || artifact["kind"] != "composition"
        || artifact.get("background").is_some_and(|c| !color(c))
    {
        return "composition";
    }
    artifact_mode(artifact)
}

pub(crate) fn artifact_mode(artifact: &Value) -> &'static str {
    match artifact.get("mode") {
        None => "design",
        Some(m) => match m.as_str() {
            Some("design" | "make" | "sites") => "design",
            Some("motion") => "motion",
            Some("slides") => "slides",
            Some("whiteboard") => "whiteboard",
            _ => "mode",
        },
    }
}

fn source(v: &Value) -> bool {
    digest(&v["sha256"])
        && v["path"].as_str().and_then(|p| p.strip_prefix("assets/")) == v["sha256"].as_str()
}

fn version(v: &Value) -> bool {
    only(
        v,
        &[
            "id",
            "sha256",
            "path",
            "mediaType",
            "width",
            "height",
            "video",
        ],
    ) && id(&v["id"])
        && source(v)
        && matches!(
            v["mediaType"].as_str(),
            Some("image/png" | "image/jpeg" | "image/webp")
        )
        && ["width", "height"]
            .iter()
            .all(|k| integer(&v[k], 1., 9_007_199_254_740_991.))
        && v.get("video").is_none_or(|video| {
            only(video, &["sha256", "path", "mediaType"])
                && source(video)
                && matches!(
                    video["mediaType"].as_str(),
                    Some("video/mp4" | "video/webm")
                )
        })
}

pub fn assets(input: &Value) -> Option<&'static str> {
    let mut ids = HashSet::new();
    let mut references = HashSet::new();
    for (key, asset) in input["assets"].as_object()? {
        if !only(asset, &["id", "name", "versions"])
            || !id(&asset["id"])
            || asset["id"] != *key
            || !asset["name"].is_string()
            || !asset["versions"].as_array().is_some_and(|a| !a.is_empty())
        {
            return Some("asset");
        }
        for item in asset["versions"].as_array()? {
            if !version(item) || !ids.insert(item["id"].as_str()?) {
                return Some("version");
            }
            references.insert((key.as_str(), item["id"].as_str()?));
        }
    }
    for image in input["images"].as_array()? {
        if !references.contains(&(image[0].as_str()?, image[1].as_str()?)) {
            return Some("reference");
        }
    }
    Some("ok")
}
