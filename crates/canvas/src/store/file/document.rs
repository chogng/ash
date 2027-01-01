//! Reopen the public object table without a JavaScript projection. Each ownership
//! edge consumes one record. Dangling IDs, cycles and unowned records fail alike.
use std::collections::HashMap;
use std::sync::Arc;

use serde_json::Value;
use serde_json::json;

use super::Index;
use super::Root;
use super::invalid;
use super::layer;
use super::validate_shape;
use crate::Error;
use crate::store::Checkpoint;
use crate::store::Prepared;
use crate::store::State;
use crate::store::Store;
use crate::store::schema;

impl Checkpoint {
    /// Materialize a complete object table for an explicit export or tool read.
    pub fn manifest(&self) -> Value {
        self.0.manifest()
    }

    pub fn serialized(&self) -> String {
        self.0.encode(None)
    }

    pub fn binary_document(&self) -> Result<Vec<u8>, Error> {
        self.binary(0, self.0.layers.len(), Some(self.0.id()), &[])
    }
}

impl<T> Store<T> {
    pub fn open_manifest(file: Value, projection: T) -> Result<Self, Error> {
        let root = Root::from_manifest(file, None, true)?;
        Ok(Self::from_root(root, projection))
    }

    pub fn prepare_manifest(
        &self,
        base: &str,
        file: Value,
        projection: T,
    ) -> Result<Prepared<T>, Error> {
        self.check(base)?;
        let old = &self.current.root;
        let root = Root::from_manifest(file, Some(old), true)?;
        if root.id() != old.id() || root.artifact() != old.artifact() {
            return Err(invalid());
        }
        Ok(Prepared {
            base: base.into(),
            next: State {
                root: Arc::new(root),
                projection,
            },
        })
    }
}

fn remove(object: &mut Value, key: &str) -> Result<Value, Error> {
    object
        .as_object_mut()
        .and_then(|map| map.shift_remove(key))
        .ok_or_else(invalid)
}

impl Root {
    pub(in crate::store) fn from_manifest(
        mut file: Value,
        previous: Option<&Self>,
        libraries: bool,
    ) -> Result<Self, Error> {
        let key = file["artifactOrder"][0]
            .as_str()
            .ok_or_else(invalid)?
            .to_owned();
        if let Some(resources) = file.get("resources") {
            schema::resource_catalog(resources, &file["artifacts"][&key])?;
        }
        let artifacts = file
            .get_mut("artifacts")
            .and_then(Value::as_object_mut)
            .ok_or_else(invalid)?;
        if artifacts.len() != 1 {
            return Err(invalid());
        }
        let artifact = artifacts.get_mut(&key).ok_or_else(invalid)?;
        let Value::Object(mut objects) = remove(artifact, "objects")? else {
            return Err(invalid());
        };
        if let Some(pins) = artifact.get_mut("commentPins") {
            schema::normalize_pins(pins).ok_or_else(invalid)?;
            if pins.as_array().is_some_and(Vec::is_empty) {
                remove(artifact, "commentPins")?;
            }
        }
        let mut composition = artifact.clone();
        let roots = remove(&mut composition, "roots")?;
        composition
            .as_object_mut()
            .ok_or_else(invalid)?
            .shift_remove("commentPins");
        if let Some(entries) = file
            .get_mut("resources")
            .and_then(|r| r.get_mut("libraries"))
        {
            let entries = entries.as_array_mut().ok_or_else(invalid)?;
            if !libraries && !entries.is_empty() {
                return Err(invalid());
            }
            for entry in entries {
                let document = entry.get_mut("document").ok_or_else(invalid)?;
                *document = Self::from_manifest(document.take(), None, false)?.manifest();
            }
        }
        let mut header = file.clone();
        let fields = header.as_object_mut().ok_or_else(invalid)?;
        for name in ["artifacts", "assets", "resources"] {
            fields.shift_remove(name);
        }
        let mode = schema::mode(&json!({"document":header, "artifact":composition}));
        if !matches!(mode, "design" | "slides" | "motion" | "whiteboard")
            || file.get("title").is_some_and(|title| !title.is_string())
        {
            return Err(invalid());
        }
        let roots = roots.as_array().ok_or_else(invalid)?;
        if let Some(cover) = composition.get("coverFrameId")
            && (mode != "slides"
                || !roots.contains(cover)
                || !cover
                    .as_str()
                    .and_then(|id| objects.get(id))
                    .is_some_and(|item| item["kind"] == "frame"))
        {
            return Err(invalid());
        }
        let assets = file["assets"].as_object().ok_or_else(invalid)?;
        if schema::assets(&json!({"assets":assets,"images":[]})) != Some("ok") {
            return Err(invalid());
        }
        let mut layers = Vec::with_capacity(objects.len());
        let mut index = Index {
            directory: None,
            slots: HashMap::with_capacity(objects.len()),
            parents: Vec::with_capacity(objects.len()),
        };
        let mut stack = roots
            .iter()
            .rev()
            .map(|id| (id.clone(), None))
            .collect::<Vec<_>>();
        while let Some((id, parent)) = stack.pop() {
            let id = id.as_str().ok_or(Error::InvalidOwnership)?;
            let mut row = objects
                .swap_remove(id)
                .filter(|node| node["id"] == id)
                .ok_or(Error::InvalidOwnership)?;
            index.register(id, parent)?;
            validate_shape(&row, assets)?;
            // The public file must be complete. Lazy pages and transient
            // controls cannot escape the editor via an offline commit.
            schema::check_layer(&mut row).ok_or_else(invalid)?;
            match row["kind"].as_str() {
                Some("frame" | "group") => {
                    if row["kind"] == "frame" && !row["clip"].is_boolean() {
                        return Err(invalid());
                    }
                    let children = row["children"].as_array().ok_or(Error::InvalidOwnership)?;
                    stack.extend(
                        children
                            .iter()
                            .rev()
                            .map(|child| (child.clone(), Some(layers.len()))),
                    );
                }
                _ if row.get("children").is_some() => return Err(Error::InvalidOwnership),
                Some("text")
                    if !row["text"].is_string()
                        || !row["fontSize"].as_f64().is_some_and(|size| size > 0.) =>
                {
                    return Err(invalid());
                }
                _ => {}
            }
            let old = previous.and_then(|root| root.layers.get(layers.len()));
            layers.push(layer(old, row));
        }
        if !objects.is_empty() {
            return Err(Error::InvalidOwnership);
        }
        Ok(Self {
            header: Arc::new(file),
            layers,
            index: Arc::new(index),
        })
    }
}
