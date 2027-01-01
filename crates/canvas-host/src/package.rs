//! ASH3 and ASH4 directories. Objects and controls are decoded by the same
//! store as the browser. A write always starts from a complete checkpoint.
use std::collections::BTreeMap;
use std::collections::BTreeSet;
use std::collections::HashSet;

use ash_canvas::store::Archive;
use ash_canvas::store::Checkpoint;
use ash_canvas::store::Store;
use serde::Deserialize;
use serde::Serialize;
use serde_json::Value;
use serde_json::json;

use crate::Document;
use crate::Error;
use crate::Result;
use crate::digest;
use crate::valid_digest;
use crate::valid_id;
use crate::valid_kind;

pub(super) const LIMIT: usize = 256 * 1024 * 1024;
pub(super) const MANIFEST_LIMIT: usize = 128 * 1024;
const CHUNK: usize = 512 * 1024;

type Block = (String, usize);
type Page = (String, Vec<Block>);
type Delta = (String, usize, Vec<u8>, String);

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Directory {
    schema_version: u8,
    document_id: String,
    mode: String,
    name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    created_at: Option<Value>,
    has_content: bool,
    blocks: Vec<Block>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pages: Option<Vec<Page>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    tiles: Option<Vec<[f64; 6]>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    ranges: Option<Vec<Vec<f64>>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    delta: Option<Delta>,
    #[serde(skip_serializing_if = "Vec::is_empty", default)]
    retired: Vec<String>,
}

impl Directory {
    fn validate(&self) -> Result<()> {
        if !matches!(self.schema_version, 3 | 4)
            || !valid_id(&self.document_id)
            || !valid_kind(&self.mode)
            || self
                .created_at
                .as_ref()
                .is_some_and(|v| v.as_f64().is_none_or(|t| t < 0.))
            || self.retired.len() > 1024
            || !self.retired.iter().all(|k| valid_digest(k))
            || self.schema_version == 3
                && (!self.retired.is_empty()
                    || self.delta.is_some()
                    || self.tiles.is_some()
                    || self.ranges.is_some())
        {
            return Err(Error::Invalid);
        }
        let mut total = 0;
        let mut check = |blocks: &[Block]| -> Result<()> {
            if blocks.is_empty() || blocks.len() > LIMIT / CHUNK + 1 {
                return Err(Error::Invalid);
            }
            for (key, size) in blocks {
                if !valid_digest(key)
                    || *size == 0
                    || !size.is_multiple_of(8)
                    || *size > LIMIT - total
                {
                    return Err(Error::Invalid);
                }
                total += size;
            }
            Ok(())
        };
        check(&self.blocks)?;
        if let Some(pages) = &self.pages {
            if self.mode != "slides" || pages.is_empty() || pages.len() > 128 {
                return Err(Error::Invalid);
            }
            let mut ids = HashSet::new();
            for (id, blocks) in pages {
                if !ids.insert(id) || !valid_id(id) {
                    return Err(Error::Invalid);
                }
                check(blocks)?;
            }
        }
        if let Some(tiles) = &self.tiles {
            if self.mode == "slides"
                || self.ranges.is_some()
                || tiles.is_empty()
                || tiles.len() + 1 != self.blocks.len()
            {
                return Err(Error::Invalid);
            }
            let mut end = 0.;
            for &[a, b, x, y, r, t] in tiles {
                if a.fract() != 0.
                    || b.fract() != 0.
                    || a < 0.
                    || b <= a
                    || b > u32::MAX as f64
                    || (if end == 0. { a > 1. } else { a != end })
                    || r < x
                    || t < y
                {
                    return Err(Error::Invalid);
                }
                end = b;
            }
        }
        if let Some(ranges) = &self.ranges {
            if self.mode == "slides" || ranges.len() != self.blocks.len() {
                return Err(Error::Invalid);
            }
            let mut end = 0.;
            for row in ranges {
                if !matches!(row.len(), 1 | 5)
                    || row[0] <= end
                    || row[0].fract() != 0.
                    || row[0] > 32768.
                    || row.len() == 5
                        && (end == 0. || row[0] - end > 64. || row[3] < row[1] || row[4] < row[2])
                {
                    return Err(Error::Invalid);
                }
                end = row[0];
            }
        }
        if let Some((base, offset, patch, result)) = &self.delta {
            let i = self
                .blocks
                .iter()
                .position(|(key, _)| key == base)
                .ok_or(Error::Invalid)?;
            if i == 0
                || self.tiles.is_none() && self.ranges.is_none()
                || self.ranges.as_ref().is_some_and(|r| r[i].len() != 5)
                || patch.is_empty()
                || patch.len() > 128
                || !valid_digest(result)
                || offset
                    .checked_add(patch.len())
                    .is_none_or(|end| end > self.blocks[i].1)
            {
                return Err(Error::Invalid);
            }
        }
        Ok(())
    }

    fn keys(&self) -> BTreeSet<String> {
        self.blocks
            .iter()
            .chain(self.pages.iter().flatten().flat_map(|(_, blocks)| blocks))
            .map(|(key, _)| key.clone())
            .collect()
    }

    fn body(
        &self,
        blocks: &[Block],
        read: &mut impl FnMut(&str, usize) -> Result<Vec<u8>>,
    ) -> Result<Value> {
        let mut data = Vec::with_capacity(blocks.iter().map(|(_, size)| size).sum());
        for (key, size) in blocks {
            let mut bytes = read(key, *size)?;
            if bytes.len() != *size || digest(&bytes) != *key {
                return Err(Error::Invalid);
            }
            if let Some((base, offset, patch, result)) = &self.delta
                && base == key
            {
                bytes
                    .get_mut(*offset..*offset + patch.len())
                    .ok_or(Error::Invalid)?
                    .copy_from_slice(patch);
                if digest(&bytes) != *result {
                    return Err(Error::Invalid);
                }
            }
            data.extend(bytes);
        }
        let file = if self.schema_version == 4 {
            Archive::read(&data, false)?.checkpoint.manifest()
        } else {
            legacy_body(&data, blocks)?
        };
        let art = composition(&file)?;
        if file["documentId"] != self.document_id
            || file.get("createdAt") != self.created_at.as_ref()
            || art["mode"].as_str().unwrap_or("design") != self.mode
            || art["roots"].as_array().ok_or(Error::Invalid)?.is_empty() == self.has_content
        {
            return Err(Error::Invalid);
        }
        Ok(file)
    }

    fn load(&self, mut read: impl FnMut(&str, usize) -> Result<Vec<u8>>) -> Result<Value> {
        self.validate()?;
        let mut file = self.body(&self.blocks, &mut read)?;
        let Some(pages) = &self.pages else {
            return Ok(file);
        };
        let key = file["artifactOrder"][0]
            .as_str()
            .ok_or(Error::Invalid)?
            .to_owned();
        let art = &mut file["artifacts"][&key];
        let mut used = HashSet::new();
        let roots = art["roots"].as_array().ok_or(Error::Invalid)?.clone();
        let objects = art["objects"].as_object_mut().ok_or(Error::Invalid)?;
        for id in roots {
            let id = id.as_str().ok_or(Error::Invalid)?;
            let Some(page) = objects[id].get("sourcePage") else {
                continue;
            };
            let page = page.as_u64().ok_or(Error::Invalid)? as usize;
            let (target, blocks) = pages.get(page).ok_or(Error::Invalid)?;
            if target != id || !used.insert(page) || objects[id]["kind"] != "frame" {
                return Err(Error::Invalid);
            }
            let body = self.body(blocks, &mut read)?;
            let source = composition(&body)?;
            if source["roots"] != json!([target])
                || source["objects"][id]["kind"] != "frame"
                || body["assets"] != json!({})
                || body.get("resources").is_some()
            {
                return Err(Error::Invalid);
            }
            objects.swap_remove(id);
            for (key, value) in source["objects"].as_object().ok_or(Error::Invalid)? {
                if objects.insert(key.clone(), value.clone()).is_some() {
                    return Err(Error::Invalid);
                }
            }
        }
        if used.len() != pages.len() {
            return Err(Error::Invalid);
        }
        Ok(file)
    }
}

pub(super) fn composition(file: &Value) -> Result<&Value> {
    file["artifactOrder"][0]
        .as_str()
        .and_then(|key| file["artifacts"].get(key))
        .ok_or(Error::Invalid)
}

fn legacy_body(input: &[u8], blocks: &[Block]) -> Result<Value> {
    if !input.starts_with(b"ASH3") || input.len() < 16 {
        return Err(Error::Invalid);
    }
    let word = |i| u32::from_le_bytes(input[i..i + 4].try_into().unwrap()) as usize;
    let (size, count, controls) = (word(4), word(8), word(12));
    let start = (16 + size).next_multiple_of(8);
    if start + count * 40 != blocks[0].1
        || blocks[0].1 + controls * 8 != input.len()
        || blocks.len() != 1 + (controls * 8).div_ceil(CHUNK)
        || blocks[1..]
            .iter()
            .enumerate()
            .any(|(i, (_, size))| *size != CHUNK.min(controls * 8 - i * CHUNK))
    {
        return Err(Error::Invalid);
    }
    let mut file: Value = serde_json::from_slice(&input[16..16 + size])?;
    let key = file["artifactOrder"][0]
        .as_str()
        .ok_or(Error::Invalid)?
        .to_owned();
    let rows = file["artifacts"][&key]["objects"]
        .as_object_mut()
        .ok_or(Error::Invalid)?;
    if rows.len() != count {
        return Err(Error::Invalid);
    }
    let mut numbers = input[start..]
        .as_chunks::<8>()
        .0
        .iter()
        .map(|chunk| f64::from_le_bytes(*chunk));
    for row in rows.values_mut() {
        let map = row.as_object_mut().ok_or(Error::Invalid)?;
        for k in ["x", "y", "width", "height", "rotation"] {
            if map
                .insert(k.into(), json!(numbers.next().ok_or(Error::Invalid)?))
                .is_some()
            {
                return Err(Error::Invalid);
            }
        }
    }
    let mut take = || {
        numbers
            .next()
            .filter(|n| n.is_finite())
            .ok_or(Error::Invalid)
    };
    let mut expand = |row: &mut Value| -> Result<()> {
        if let Some(n) = row["nodes"].as_u64() {
            if !(2..=10000).contains(&n) {
                return Err(Error::Invalid);
            }
            let mut anchors = vec![];
            for _ in 0..n {
                anchors.push(json!({"x":take()?,"y":take()?,"incoming":{"x":take()?,"y":take()?},"outgoing":{"x":take()?,"y":take()?}}));
            }
            row["nodes"] = Value::Array(anchors);
        }
        Ok(())
    };
    for row in rows.values_mut() {
        expand(row)?;
        for part in row
            .get_mut("subpaths")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            expand(part)?;
        }
    }
    if numbers.next().is_some() {
        return Err(Error::Invalid);
    }
    Ok(file)
}

pub(super) fn decode(
    kind: &str,
    id: &str,
    manifest: &[u8],
    portable: bool,
    read: impl FnMut(&str, usize) -> Result<Vec<u8>>,
) -> Result<Document> {
    if !valid_kind(kind) || !valid_id(id) || manifest.len() > LIMIT {
        return Err(Error::Invalid);
    }
    let file: Value = serde_json::from_slice(manifest)?;
    let (store, previous, name) = if matches!(file["schemaVersion"].as_u64(), Some(3 | 4)) {
        if manifest.len() > MANIFEST_LIMIT {
            return Err(Error::Invalid);
        }
        let index: Directory = serde_json::from_value(file)?;
        if index.document_id != id
            || index.mode != kind
            || portable
                && (index.schema_version != 4 || index.delta.is_some() || !index.retired.is_empty())
        {
            return Err(Error::Invalid);
        }
        let file = index.load(read)?;
        let name = index.name.clone();
        (Store::open_manifest(file, ())?, Some(index), name)
    } else {
        if portable {
            return Err(Error::Invalid);
        }
        let name = file["title"].as_str().unwrap_or(kind).to_owned();
        let store = if file["version"] == 1
            && kind == "design"
            && file.as_object().is_some_and(|o| o.len() == 2)
        {
            let mut uid = uuid::Uuid::try_parse(id)
                .map_err(|_| Error::Invalid)?
                .into_bytes();
            uid[15] ^= 1;
            let shapes = file["shapes"].as_array().ok_or(Error::Invalid)?;
            if shapes
                .iter()
                .any(|s| s["kind"] == "image" || s["kind"] == "frame")
            {
                return Err(Error::Invalid);
            }
            let legacy = Store::open(&json!({"schemaVersion":2,"documentId":id,"artifactId":uuid::Uuid::from_bytes(uid).to_string(),"shapes":shapes,"assets":[]}).to_string(),())?;
            Store::open_manifest(legacy.checkpoint().manifest(), ())?
        } else {
            if file["documentId"] != id
                || composition(&file)?["mode"].as_str().unwrap_or("design") != kind
            {
                return Err(Error::Invalid);
            }
            Store::open_manifest(file, ())?
        };
        (store, None, name)
    };
    Ok(Document {
        store,
        resource: format!("ash-artifacts:/{kind}/{id}"),
        kind: kind.into(),
        name,
        previous,
        disk_revision: digest(manifest),
    })
}

pub struct Plan {
    pub manifest: String,
    pub blocks: BTreeMap<String, Vec<u8>>,
    pub collect: Vec<String>,
}

pub(super) fn encode(
    root: &Checkpoint,
    kind: &str,
    name: &str,
    old: Option<&Directory>,
) -> Result<Plan> {
    let data = root.binary_document()?;
    if data.len() > LIMIT {
        return Err(Error::TooLarge);
    }
    let file = root.manifest();
    let mut blocks = BTreeMap::new();
    let chunks = data
        .chunks(CHUNK)
        .map(|bytes| {
            let key = digest(bytes);
            blocks.entry(key.clone()).or_insert_with(|| bytes.to_vec());
            (key, bytes.len())
        })
        .collect::<Vec<_>>();
    let mut directory = Directory {
        schema_version: 4,
        document_id: file["documentId"].as_str().ok_or(Error::Invalid)?.into(),
        mode: kind.into(),
        name: name.into(),
        created_at: file.get("createdAt").cloned(),
        has_content: !composition(&file)?["roots"]
            .as_array()
            .ok_or(Error::Invalid)?
            .is_empty(),
        blocks: chunks,
        delta: None,
        tiles: None,
        ranges: None,
        pages: None,
        retired: vec![],
    };
    let mut collect = vec![];
    if let Some(previous) = old {
        let current = directory.keys();
        let prior = previous.keys();
        directory.retired = prior.difference(&current).take(1024).cloned().collect();
        collect = previous
            .retired
            .iter()
            .filter(|key| !current.contains(*key) && !prior.contains(*key))
            .cloned()
            .collect();
    }
    directory.validate()?;
    let manifest = serde_json::to_string(&directory)?;
    if manifest.len() > MANIFEST_LIMIT {
        return Err(Error::TooLarge);
    }
    Ok(Plan {
        manifest,
        blocks,
        collect,
    })
}
