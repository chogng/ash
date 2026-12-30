use std::collections::BTreeMap;
use std::sync::Arc;

use serde::Deserialize;
use serde::Serialize;
use uuid::Uuid;

use crate::Error;
use crate::codec::number;
use crate::codec::present;

/// Ash keys are case-sensitive even though hexadecimal UUID digits may use either case.
#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
#[serde(try_from = "String")]
pub struct Id(Arc<str>);

impl TryFrom<String> for Id {
    type Error = Error;

    fn try_from(value: String) -> Result<Self, Error> {
        if value.len() != 36 || Uuid::try_parse(&value).is_err() {
            return Err(Error::InvalidId);
        }
        Ok(Self(value.into()))
    }
}

impl Id {
    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Manifest {
    pub schema_version: u8,
    pub document_id: Id,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub title: Option<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub created_at: Option<Timestamp>,
    pub artifact_order: [Id; 1],
    pub artifacts: BTreeMap<Id, Composition>,
    pub assets: EmptyAssets,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
pub(crate) struct Timestamp(#[serde(serialize_with = "number")] pub f64);

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct EmptyAssets {}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum ArtifactKind {
    Composition,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) enum Mode {
    #[default]
    Design,
    Whiteboard,
    Slides,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub(crate) struct Composition {
    pub kind: ArtifactKind,
    #[serde(default, deserialize_with = "present")]
    pub background: Option<String>,
    #[serde(default)]
    pub mode: Mode,
    pub roots: Vec<Id>,
    pub objects: BTreeMap<Id, Arc<Shape>>,
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ShapeKind {
    Rectangle,
    Ellipse,
    Frame,
}

#[derive(Clone, Debug, Deserialize, PartialEq, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Shape {
    pub id: Id,
    #[serde(serialize_with = "number")]
    pub x: f64,
    #[serde(serialize_with = "number")]
    pub y: f64,
    #[serde(serialize_with = "number")]
    pub width: f64,
    #[serde(serialize_with = "number")]
    pub height: f64,
    #[serde(serialize_with = "number")]
    pub rotation: f64,
    pub fill: String,
    pub kind: ShapeKind,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub clip: Option<bool>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub children: Option<Vec<Id>>,
}

pub(crate) fn valid_color(color: &str) -> bool {
    matches!(color.len(), 7 | 9)
        && color.starts_with('#')
        && color[1..].bytes().all(|byte| byte.is_ascii_hexdigit())
}

impl Shape {
    /// Match the free-layout size floor after validating the authored dimensions.
    pub(crate) fn normalize(&mut self) -> Result<(), crate::EditError> {
        let valid = self.x.is_finite()
            && self.y.is_finite()
            && self.rotation.is_finite()
            && self.width.is_finite()
            && self.width > 0.0
            && self.height.is_finite()
            && self.height > 0.0
            && valid_color(&self.fill)
            && self.clip.is_some() == (self.kind == ShapeKind::Frame)
            && self.children.is_some() == (self.kind == ShapeKind::Frame);
        if !valid {
            return Err(crate::EditError::InvalidShape);
        }
        const MIN_SIZE: f64 = 0.001;
        self.width = self.width.max(MIN_SIZE);
        self.height = self.height.max(MIN_SIZE);
        Ok(())
    }
}

pub(crate) type Parents = BTreeMap<Id, Option<Id>>;

impl Manifest {
    pub(crate) fn composition(&self) -> &Composition {
        &self.artifacts[&self.artifact_order[0]]
    }

    pub(crate) fn composition_mut(&mut self) -> &mut Composition {
        self.artifacts
            .get_mut(&self.artifact_order[0])
            .expect("validated composition")
    }

    pub(crate) fn validate(&mut self) -> Result<Parents, Error> {
        if self.schema_version != 2
            || self.artifacts.len() != 1
            || !self.artifacts.contains_key(&self.artifact_order[0])
            || self
                .created_at
                .as_ref()
                .is_some_and(|time| !time.0.is_finite() || time.0 < 0.0)
            || self.title.as_ref().is_some_and(|title| {
                title.is_empty()
                    || title.encode_utf16().count() > 200
                    || title.trim() != title
                    || title.contains(['\r', '\n', '\0'])
            })
        {
            return Err(Error::InvalidDocument);
        }
        let scene = self.composition_mut();
        if scene
            .background
            .as_deref()
            .is_some_and(|color| !valid_color(color))
        {
            return Err(Error::InvalidDocument);
        }
        for node in scene.objects.values_mut() {
            Arc::make_mut(node)
                .normalize()
                .map_err(|_| Error::InvalidDocument)?;
        }
        // Walk the flat v2 ownership graph iteratively. A second visit also catches cycles.
        let mut parents = Parents::new();
        let mut pending: Vec<_> = scene.roots.iter().map(|id| (id, None)).collect();
        while let Some((id, parent)) = pending.pop() {
            let shape = scene.objects.get(id).ok_or(Error::InvalidOwnership)?;
            if id != &shape.id || parents.insert(id.clone(), parent).is_some() {
                return Err(Error::InvalidOwnership);
            }
            if let Some(children) = &shape.children {
                pending.extend(children.iter().map(|child| (child, Some(id.clone()))));
            }
        }
        if parents.len() != scene.objects.len() {
            return Err(Error::InvalidOwnership);
        }
        Ok(parents)
    }
}
