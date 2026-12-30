use std::sync::Arc;

use serde::Deserialize;
use thiserror::Error;

use crate::Id;
use crate::Shape;
use crate::ShapeKind;
use crate::model::Composition;
use crate::model::Parents;

#[derive(Debug, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", deny_unknown_fields)]
pub enum Edit {
    Add {
        id: Id,
        parent: Option<Id>,
        shape: NewShape,
    },
    Update {
        id: Id,
        fields: Fields,
    },
    Remove {
        id: Id,
    },
    // Only a local gesture supplies a world delta. Tool updates use parent-local fields.
    #[serde(skip)]
    Translate {
        id: Id,
        dx: f64,
        dy: f64,
    },
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewShape {
    pub kind: ShapeKind,
    pub bounds: Bounds,
    pub fill: String,
    #[serde(default, deserialize_with = "crate::codec::present")]
    pub clip: Option<bool>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Bounds {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Fields {
    pub x: Option<f64>,
    pub y: Option<f64>,
    pub width: Option<f64>,
    pub height: Option<f64>,
    pub rotation: Option<f64>,
    pub fill: Option<String>,
    // The tool schema can send all fields with null for the unchanged ones.
    pub text: Option<String>,
    pub font: Option<f64>,
}

#[derive(Clone, Copy, Debug, Eq, Error, PartialEq)]
pub enum EditError {
    #[error("duplicateId")]
    DuplicateId,
    #[error("missingTarget")]
    MissingTarget,
    #[error("invalidParent")]
    InvalidParent,
    #[error("invalidShape")]
    InvalidShape,
    #[error("unsupportedEdit")]
    UnsupportedEdit,
}

impl Composition {
    pub(crate) fn apply(
        &mut self,
        parents: &mut Arc<Parents>,
        edit: Edit,
    ) -> Result<(), EditError> {
        match edit {
            Edit::Add { id, parent, shape } => {
                if self.objects.contains_key(&id) {
                    return Err(EditError::DuplicateId);
                }
                let bounds = shape.bounds;
                let mut node = Shape {
                    id: id.clone(),
                    kind: shape.kind,
                    clip: shape.clip,
                    x: bounds.x,
                    y: bounds.y,
                    width: bounds.width,
                    height: bounds.height,
                    rotation: 0.0,
                    fill: shape.fill,
                    children: (shape.kind == ShapeKind::Frame).then(Vec::new),
                };
                node.normalize()?;
                self.children(parent.as_ref())?.push(id.clone());
                self.objects.insert(id.clone(), Arc::new(node));
                Arc::make_mut(parents).insert(id, parent);
            }
            Edit::Remove { id } => {
                let parent = parents.get(&id).ok_or(EditError::MissingTarget)?;
                self.children(parent.as_ref())?.retain(|child| *child != id);
                let parents = Arc::make_mut(parents);
                let mut pending = vec![id];
                while let Some(key) = pending.pop() {
                    parents.remove(&key);
                    let shape = self.objects.remove(&key).ok_or(EditError::MissingTarget)?;
                    if let Some(children) = &shape.children {
                        pending.extend(children.iter().cloned());
                    }
                }
            }
            Edit::Translate { id, dx, dy } => {
                let shape = self.objects.get(&id).ok_or(EditError::MissingTarget)?;
                let mut angle = 0.0;
                let mut key = &id;
                while let Some(parent) = &parents[key] {
                    angle += self.objects[parent].rotation;
                    key = parent;
                }
                let (sin, cos) = (-angle).to_radians().sin_cos();
                self.update(
                    &id,
                    Fields {
                        x: Some(shape.x + (dx * cos - dy * sin)),
                        y: Some(shape.y + (dx * sin + dy * cos)),
                        ..Fields::default()
                    },
                )?;
            }
            Edit::Update { id, fields } => self.update(&id, fields)?,
        }
        Ok(())
    }

    fn children(&mut self, parent: Option<&Id>) -> Result<&mut Vec<Id>, EditError> {
        let Some(id) = parent else {
            return Ok(&mut self.roots);
        };
        let shape = self.objects.get_mut(id).ok_or(EditError::InvalidParent)?;
        Arc::make_mut(shape)
            .children
            .as_mut()
            .ok_or(EditError::InvalidParent)
    }

    fn update(&mut self, id: &Id, fields: Fields) -> Result<(), EditError> {
        if fields.text.is_some() || fields.font.is_some() {
            return Err(EditError::UnsupportedEdit);
        }
        let node = self.objects.get_mut(id).ok_or(EditError::MissingTarget)?;
        let shape = Arc::make_mut(node);
        shape.x = fields.x.unwrap_or(shape.x);
        shape.y = fields.y.unwrap_or(shape.y);
        shape.width = fields.width.unwrap_or(shape.width);
        shape.height = fields.height.unwrap_or(shape.height);
        shape.rotation = fields.rotation.unwrap_or(shape.rotation);
        if let Some(fill) = fields.fill {
            shape.fill = fill;
        }
        shape.normalize()
    }
}
